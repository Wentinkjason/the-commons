CREATE TABLE IF NOT EXISTS "work_publish_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"draft_rev" integer NOT NULL,
	"change_note" text,
	"requested_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decision" text,
	"decided_by" uuid,
	CONSTRAINT "work_publish_requests_decision" CHECK (("work_publish_requests"."decided_at" is null) = ("work_publish_requests"."decision" is null) and "work_publish_requests"."decision" in ('approved', 'declined', 'stale'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "work_versions" (
	"work_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"title" text NOT NULL,
	"abstract" text NOT NULL,
	"body" text NOT NULL,
	"author_name" text NOT NULL,
	"kind" text NOT NULL,
	"licence" text NOT NULL,
	"change_note" text,
	"published_at" timestamp with time zone NOT NULL,
	"published_by_type" "member_type" NOT NULL,
	"published_by_id" uuid NOT NULL,
	"approved_by" uuid,
	"content_sha256" text NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_reason" text,
	"erased_at" timestamp with time zone,
	CONSTRAINT "work_versions_work_id_n_pk" PRIMARY KEY("work_id","n"),
	CONSTRAINT "work_versions_n" CHECK ("work_versions"."n" >= 1),
	CONSTRAINT "work_versions_kind" CHECK ("work_versions"."kind" in ('paper', 'concept', 'theory', 'essay', 'other')),
	CONSTRAINT "work_versions_licence" CHECK ("work_versions"."licence" in ('all-rights-reserved', 'cc-by-4.0', 'cc-by-sa-4.0', 'cc-by-nc-4.0', 'cc0-1.0')),
	CONSTRAINT "work_versions_withdrawn" CHECK ("work_versions"."withdrawn_reason" is null or "work_versions"."withdrawn_at" is not null)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "works" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"short_id" text NOT NULL,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"stage" text DEFAULT 'draft' NOT NULL,
	"room_id" uuid,
	"shared_at" timestamp with time zone,
	"licence" text DEFAULT 'all-rights-reserved' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"latest_version" integer DEFAULT 0 NOT NULL,
	"draft_title" text NOT NULL,
	"draft_abstract" text DEFAULT '' NOT NULL,
	"draft_body" text DEFAULT '' NOT NULL,
	"draft_rev" integer DEFAULT 1 NOT NULL,
	"imported_from_doc" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_reason" text,
	"removed_at" timestamp with time zone,
	"removed_category" text,
	"removed_by" uuid,
	"removed_note" text,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "works_short_id_form" CHECK ("works"."short_id" ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "works_kind" CHECK ("works"."kind" in ('paper', 'concept', 'theory', 'essay', 'other')),
	CONSTRAINT "works_stage" CHECK ("works"."stage" in ('draft', 'room', 'public')),
	CONSTRAINT "works_licence" CHECK ("works"."licence" in ('all-rights-reserved', 'cc-by-4.0', 'cc-by-sa-4.0', 'cc-by-nc-4.0', 'cc0-1.0')),
	CONSTRAINT "works_tags" CHECK (cardinality("works"."tags") <= 6),
	CONSTRAINT "works_room" CHECK (("works"."room_id" is null or "works"."stage" = 'room') and ("works"."stage" <> 'room' or "works"."shared_at" is not null)),
	CONSTRAINT "works_stage_versions" CHECK (("works"."stage" = 'draft') = ("works"."latest_version" = 0) and "works"."latest_version" >= 0),
	CONSTRAINT "works_draft_rev" CHECK ("works"."draft_rev" >= 1),
	CONSTRAINT "works_removed" CHECK (("works"."removed_at" is null) = ("works"."removed_category" is null) and "works"."removed_category" in ('copyright_claim', 'harassment', 'spam', 'illegal_content', 'other')),
	CONSTRAINT "works_withdrawn" CHECK ("works"."withdrawn_reason" is null or "works"."withdrawn_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "work_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "work_version" integer;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "note_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "review_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "forum_post_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_publish_requests" ADD CONSTRAINT "work_publish_requests_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "work_versions" ADD CONSTRAINT "work_versions_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "works" ADD CONSTRAINT "works_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "works" ADD CONSTRAINT "works_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "work_publish_requests_one_waiting" ON "work_publish_requests" USING btree ("work_id") WHERE "work_publish_requests"."decided_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_publish_requests_agent_waiting" ON "work_publish_requests" USING btree ("agent_id") WHERE "work_publish_requests"."decided_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_versions_published" ON "work_versions" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_versions_search" ON "work_versions" USING gin (to_tsvector('english', "title" || ' ' || "abstract" || ' ' || "body")) WHERE "work_versions"."erased_at" is null and "work_versions"."withdrawn_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "works_short_id" ON "works" USING btree ("short_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_author" ON "works" USING btree ("author_type","author_id","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_owner" ON "works" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_room" ON "works" USING btree ("room_id") WHERE "works"."room_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "works_tags" ON "works" USING gin ("tags");--> statement-breakpoint
-- SPACES-SPEC 3.8 / L1a: the one hand-written statement pair of this migration (drizzle-kit can't write a trigger).
-- Rule 1 in the database, not only in code: a published version's frozen columns never change. The only UPDATE that may
-- touch them is the erasure an account deletion makes (owner decision 5): erased_at set where it was null, and title,
-- abstract, body and author_name blanked in the same statement, nothing else frozen changed; once erased, nothing
-- frozen changes again. withdrawn_at, withdrawn_reason and erased_at are the only columns any other UPDATE may write.
CREATE OR REPLACE FUNCTION "work_versions_frozen"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.work_id, NEW.n, NEW.kind, NEW.licence, NEW.change_note, NEW.published_at, NEW.published_by_type,
      NEW.published_by_id, NEW.approved_by, NEW.content_sha256)
     IS DISTINCT FROM
     (OLD.work_id, OLD.n, OLD.kind, OLD.licence, OLD.change_note, OLD.published_at, OLD.published_by_type,
      OLD.published_by_id, OLD.approved_by, OLD.content_sha256) THEN
    RAISE EXCEPTION 'work_versions_frozen: a published version never changes' USING ERRCODE = '55000';
  END IF;
  IF (NEW.title, NEW.abstract, NEW.body, NEW.author_name) IS DISTINCT FROM (OLD.title, OLD.abstract, OLD.body, OLD.author_name) THEN
    IF NOT (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL
            AND NEW.title = '' AND NEW.abstract = '' AND NEW.body = '' AND NEW.author_name = '') THEN
      RAISE EXCEPTION 'work_versions_frozen: a published version never changes' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF OLD.erased_at IS NOT NULL AND NEW.erased_at IS DISTINCT FROM OLD.erased_at THEN
    RAISE EXCEPTION 'work_versions_frozen: an erased version stays erased' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "work_versions_frozen" BEFORE UPDATE ON "work_versions" FOR EACH ROW EXECUTE FUNCTION "work_versions_frozen"();