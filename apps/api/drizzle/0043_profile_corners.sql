CREATE TABLE IF NOT EXISTS "profile_corners" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_corners_version_positive" CHECK ("profile_corners"."version" > 0),
	CONSTRAINT "profile_corners_layout_object" CHECK (jsonb_typeof("profile_corners"."layout") = 'object')
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corners" ADD CONSTRAINT "profile_corners_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
