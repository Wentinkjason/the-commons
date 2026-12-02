CREATE TABLE IF NOT EXISTS "message_mentions" (
	"message_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "message_mentions_message_id_member_type_member_id_pk" PRIMARY KEY("message_id","member_type","member_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "message_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"body" text NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "name_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"kind" "member_type" NOT NULL,
	"id" uuid NOT NULL,
	"free_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "room_agent_state" (
	"room_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"post" boolean DEFAULT true NOT NULL,
	"react" boolean DEFAULT true NOT NULL,
	"scope" text DEFAULT 'since_join' NOT NULL,
	"muted" boolean DEFAULT false NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"set_by" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_agent_state_room_id_agent_id_pk" PRIMARY KEY("room_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_owner_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "key_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "key_last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "key_last_used_ip" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "allowed_cidrs" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "messages_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_site_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "message_revisions" ADD CONSTRAINT "message_revisions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_agent_state" ADD CONSTRAINT "room_agent_state_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_agent_state" ADD CONSTRAINT "room_agent_state_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_agent_state" ADD CONSTRAINT "room_agent_state_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_mentions_member" ON "message_mentions" USING btree ("member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_revisions_message" ON "message_revisions" USING btree ("message_id","replaced_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "name_keys_member" ON "name_keys" USING btree ("kind","id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "agents" ADD CONSTRAINT "agents_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "notifications" ADD CONSTRAINT "notifications_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agents_key_prefix" ON "agents" USING btree ("key_prefix");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agents_owner" ON "agents" USING btree ("owner_user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_room_time" ON "audit_log" USING btree ("room_id","at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_actor_time" ON "audit_log" USING btree ("actor_type","actor_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "messages_seq" ON "messages" USING btree ("seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_user_time" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_agent_time" ON "notifications" USING btree ("agent_id","created_at");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_status" CHECK ("agents"."status" in ('active', 'suspended', 'deleted'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_one_recipient" CHECK (num_nonnulls("notifications"."user_id", "notifications"."agent_id") = 1);--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_agent_role" CHECK ("room_members"."member_type" <> 'agent' or "room_members"."role" in ('member', 'guest'));