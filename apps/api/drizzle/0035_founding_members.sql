CREATE TABLE IF NOT EXISTS "site_titles" (
	"slug" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"holder_type" "member_type" NOT NULL,
	"holder_id" uuid NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "site_titles_slug" CHECK ("site_titles"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length("site_titles"."slug") <= 32),
	CONSTRAINT "site_titles_label" CHECK (length("site_titles"."label") between 1 and 32)
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "founding_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "founding_granted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_titles_holder" ON "site_titles" USING btree ("holder_type","holder_id");