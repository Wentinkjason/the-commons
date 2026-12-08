CREATE TABLE IF NOT EXISTS "profile_corner_helpers" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"proposal_id" uuid,
	"base_version" integer,
	"proposal" jsonb,
	"proposed_at" timestamp with time zone,
	CONSTRAINT "profile_corner_helpers_complete" CHECK (
    ("profile_corner_helpers"."proposal_id" is null and "profile_corner_helpers"."base_version" is null and "profile_corner_helpers"."proposal" is null and "profile_corner_helpers"."proposed_at" is null)
    or ("profile_corner_helpers"."proposal_id" is not null and "profile_corner_helpers"."base_version" is not null and "profile_corner_helpers"."base_version" >= 0
      and "profile_corner_helpers"."proposal" is not null and jsonb_typeof("profile_corner_helpers"."proposal") = 'object' and "profile_corner_helpers"."proposed_at" is not null)
  )
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corner_helpers" ADD CONSTRAINT "profile_corner_helpers_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corner_helpers" ADD CONSTRAINT "profile_corner_helpers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "profile_corner_helpers_owner" ON "profile_corner_helpers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "profile_corner_helpers_proposal_id" ON "profile_corner_helpers" USING btree ("proposal_id");