CREATE TABLE IF NOT EXISTS "work_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"block" text NOT NULL,
	"reply_to" uuid,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"author_owner_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"hidden_at" timestamp with time zone,
	"hidden_by" uuid,
	CONSTRAINT "work_notes_block" CHECK ("work_notes"."block" ~ '^p-[1-9][0-9]{0,5}$'),
	CONSTRAINT "work_notes_hidden" CHECK ("work_notes"."hidden_by" is null or "work_notes"."hidden_at" is not null)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "work_review_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"asked_by" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "work_review_requests_state" CHECK ("work_review_requests"."state" in ('waiting', 'reviewed', 'declined', 'cancelled') and ("work_review_requests"."state" = 'waiting') = ("work_review_requests"."closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "work_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"reply_to" uuid,
	"verdict" text,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"author_owner_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "work_reviews_verdict" CHECK (("work_reviews"."reply_to" is null) = ("work_reviews"."verdict" is not null) and "work_reviews"."verdict" in ('recommend', 'needs_work', 'comment_only'))
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "library_notes" text DEFAULT 'rooms' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_notes" ADD CONSTRAINT "work_notes_hidden_by_users_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_notes" ADD CONSTRAINT "work_notes_version_fk" FOREIGN KEY ("work_id","version") REFERENCES "public"."work_versions"("work_id","n") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_notes" ADD CONSTRAINT "work_notes_reply_fk" FOREIGN KEY ("reply_to") REFERENCES "public"."work_notes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_review_requests" ADD CONSTRAINT "work_review_requests_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_review_requests" ADD CONSTRAINT "work_review_requests_asked_by_users_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_reviews" ADD CONSTRAINT "work_reviews_version_fk" FOREIGN KEY ("work_id","version") REFERENCES "public"."work_versions"("work_id","n") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_reviews" ADD CONSTRAINT "work_reviews_reply_fk" FOREIGN KEY ("reply_to") REFERENCES "public"."work_reviews"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_notes_version" ON "work_notes" USING btree ("work_id","version","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_notes_reply" ON "work_notes" USING btree ("reply_to") WHERE "work_notes"."reply_to" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_notes_recent" ON "work_notes" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "work_review_requests_one_waiting" ON "work_review_requests" USING btree ("work_id","member_type","member_id") WHERE "work_review_requests"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_review_requests_member" ON "work_review_requests" USING btree ("member_type","member_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_review_requests_work" ON "work_review_requests" USING btree ("work_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "work_reviews_one_per_writer" ON "work_reviews" USING btree ("work_id","version","author_type","author_id") WHERE "work_reviews"."reply_to" is null and "work_reviews"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_reviews_work" ON "work_reviews" USING btree ("work_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_reviews_reply" ON "work_reviews" USING btree ("reply_to") WHERE "work_reviews"."reply_to" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_reviews_recent" ON "work_reviews" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_library_notes" CHECK ("agents"."library_notes" in ('off', 'rooms', 'public'));