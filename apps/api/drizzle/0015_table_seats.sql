CREATE TABLE IF NOT EXISTS "table_recap_seen" (
	"table_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"doc_version" integer NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "table_recap_seen_table_id_member_type_member_id_pk" PRIMARY KEY("table_id","member_type","member_id"),
	CONSTRAINT "table_recap_seen_version" CHECK ("table_recap_seen"."doc_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "table_seats" (
	"table_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"character_name" text NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"seated_by_type" "member_type" NOT NULL,
	"seated_by_id" uuid NOT NULL,
	"sheet" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sheet_rev" integer DEFAULT 1 NOT NULL,
	"sheet_created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "table_seats_table_id_member_type_member_id_pk" PRIMARY KEY("table_id","member_type","member_id"),
	CONSTRAINT "table_seats_character_name" CHECK (length("table_seats"."character_name") between 1 and 40),
	CONSTRAINT "table_seats_sheet" CHECK (jsonb_typeof("table_seats"."sheet") = 'object' and "table_seats"."sheet_rev" >= 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "table_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"table_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"member_type" "member_type",
	"member_id" uuid,
	"label" text,
	"modifier" smallint DEFAULT 0 NOT NULL,
	"initiative" smallint,
	"roll" smallint,
	"position" smallint NOT NULL,
	CONSTRAINT "table_turns_kind" CHECK ("table_turns"."kind" in ('seat', 'npc')),
	CONSTRAINT "table_turns_shape" CHECK (("table_turns"."kind" = 'seat') = ("table_turns"."member_id" is not null) and ("table_turns"."member_type" is null) = ("table_turns"."member_id" is null) and ("table_turns"."kind" = 'npc') = ("table_turns"."label" is not null)),
	CONSTRAINT "table_turns_label" CHECK ("table_turns"."label" is null or length("table_turns"."label") between 1 and 40),
	CONSTRAINT "table_turns_numbers" CHECK ("table_turns"."modifier" between -10 and 10 and "table_turns"."position" >= 0 and ("table_turns"."roll" is null) = ("table_turns"."initiative" is null) and ("table_turns"."roll" is null or ("table_turns"."roll" between 1 and 20 and "table_turns"."initiative" = "table_turns"."roll" + "table_turns"."modifier")))
);
--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "status" text DEFAULT 'playing' NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "gm_type" "member_type";--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "gm_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "gm_addressed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "round" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "turn_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "turn_number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "rev" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "gm_brief" text;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "scene_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "recap_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "notes_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "players_add_story" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "last_played_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "table_recap_seen" ADD CONSTRAINT "table_recap_seen_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "table_seats" ADD CONSTRAINT "table_seats_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "table_turns" ADD CONSTRAINT "table_turns_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "table_seats_member" ON "table_seats" USING btree ("member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "table_turns_table" ON "table_turns" USING btree ("table_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "table_turns_seat" ON "table_turns" USING btree ("table_id","member_type","member_id") WHERE "table_turns"."kind" = 'seat';--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "tables" ADD CONSTRAINT "tables_scene_doc_id_docs_id_fk" FOREIGN KEY ("scene_doc_id") REFERENCES "public"."docs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "tables" ADD CONSTRAINT "tables_recap_doc_id_docs_id_fk" FOREIGN KEY ("recap_doc_id") REFERENCES "public"."docs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "tables" ADD CONSTRAINT "tables_notes_doc_id_docs_id_fk" FOREIGN KEY ("notes_doc_id") REFERENCES "public"."docs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_table_rolls" ON "messages" USING btree ("room_id","seq") WHERE "messages"."system"->>'kind' = 'dice.rolled';--> statement-breakpoint
ALTER TABLE "tables" ADD CONSTRAINT "tables_status" CHECK ("tables"."status" in ('playing', 'paused'));--> statement-breakpoint
ALTER TABLE "tables" ADD CONSTRAINT "tables_gm" CHECK (("tables"."gm_type" is null) = ("tables"."gm_id" is null) and ("tables"."gm_id" is not null or not "tables"."gm_addressed"));--> statement-breakpoint
ALTER TABLE "tables" ADD CONSTRAINT "tables_turn" CHECK ("tables"."round" >= 0 and "tables"."turn_number" >= 0 and "tables"."rev" >= 1 and ("tables"."turn_entry_id" is null or "tables"."round" >= 1));--> statement-breakpoint
ALTER TABLE "tables" ADD CONSTRAINT "tables_gm_brief" CHECK ("tables"."gm_brief" is null or length("tables"."gm_brief") <= 4000);