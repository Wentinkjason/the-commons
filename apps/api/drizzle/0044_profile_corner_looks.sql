CREATE TABLE IF NOT EXISTS "profile_corner_looks" (
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"layout" jsonb NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_corner_looks_user_id_version_pk" PRIMARY KEY("user_id","version"),
	CONSTRAINT "profile_corner_looks_version_positive" CHECK ("profile_corner_looks"."version" > 0),
	CONSTRAINT "profile_corner_looks_layout_object" CHECK (jsonb_typeof("profile_corner_looks"."layout") = 'object')
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corner_looks" ADD CONSTRAINT "profile_corner_looks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
