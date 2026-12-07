CREATE TABLE IF NOT EXISTS "glossary_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"term_id" uuid NOT NULL,
	"name" text NOT NULL,
	"community" text,
	"position" integer NOT NULL,
	"added_by_type" "member_type",
	"added_by_id" uuid,
	"added_at" timestamp with time zone NOT NULL,
	CONSTRAINT "glossary_aliases_name_len" CHECK (char_length("glossary_aliases"."name") between 1 and 60),
	CONSTRAINT "glossary_aliases_community_len" CHECK ("glossary_aliases"."community" is null or char_length("glossary_aliases"."community") between 1 and 40),
	CONSTRAINT "glossary_aliases_added_by" CHECK (("glossary_aliases"."added_by_type" is null) = ("glossary_aliases"."added_by_id" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "glossary_related" (
	"term_a" uuid NOT NULL,
	"term_b" uuid NOT NULL,
	CONSTRAINT "glossary_related_term_a_term_b_pk" PRIMARY KEY("term_a","term_b"),
	CONSTRAINT "glossary_related_order" CHECK ("glossary_related"."term_a" < "glossary_related"."term_b")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "glossary_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"term_id" uuid,
	"name" text DEFAULT '' NOT NULL,
	"meaning" text DEFAULT '' NOT NULL,
	"example" text DEFAULT '' NOT NULL,
	"community" text,
	"note" text DEFAULT '' NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_user_id" uuid,
	"reason" text,
	"result_term_id" uuid,
	CONSTRAINT "glossary_submissions_kind" CHECK ("glossary_submissions"."kind" in ('new_term', 'also_called', 'fix')),
	CONSTRAINT "glossary_submissions_status" CHECK ("glossary_submissions"."status" in ('pending', 'approved', 'declined')),
	CONSTRAINT "glossary_submissions_term" CHECK ("glossary_submissions"."kind" = 'new_term' or "glossary_submissions"."term_id" is not null),
	CONSTRAINT "glossary_submissions_name_len" CHECK (char_length("glossary_submissions"."name") <= 60),
	CONSTRAINT "glossary_submissions_meaning_len" CHECK (char_length("glossary_submissions"."meaning") <= 500),
	CONSTRAINT "glossary_submissions_example_len" CHECK (char_length("glossary_submissions"."example") <= 300),
	CONSTRAINT "glossary_submissions_community_len" CHECK ("glossary_submissions"."community" is null or char_length("glossary_submissions"."community") between 1 and 40),
	CONSTRAINT "glossary_submissions_note_len" CHECK (char_length("glossary_submissions"."note") <= 500),
	CONSTRAINT "glossary_submissions_reason_len" CHECK ("glossary_submissions"."reason" is null or char_length("glossary_submissions"."reason") between 1 and 200),
	CONSTRAINT "glossary_submissions_decided" CHECK (("glossary_submissions"."status" = 'pending') = ("glossary_submissions"."decided_at" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "glossary_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"meaning" text NOT NULL,
	"example" text DEFAULT '' NOT NULL,
	"not_confused" text DEFAULT '' NOT NULL,
	"added_by_type" "member_type",
	"added_by_id" uuid,
	"added_at" timestamp with time zone NOT NULL,
	"changed_by_type" "member_type",
	"changed_by_id" uuid,
	"changed_at" timestamp with time zone NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "glossary_terms_slug_form" CHECK ("glossary_terms"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("glossary_terms"."slug") <= 60),
	CONSTRAINT "glossary_terms_name_len" CHECK (char_length("glossary_terms"."name") between 1 and 60),
	CONSTRAINT "glossary_terms_meaning_len" CHECK (char_length("glossary_terms"."meaning") between 1 and 500),
	CONSTRAINT "glossary_terms_example_len" CHECK (char_length("glossary_terms"."example") <= 300),
	CONSTRAINT "glossary_terms_not_confused_len" CHECK (char_length("glossary_terms"."not_confused") <= 300),
	CONSTRAINT "glossary_terms_added_by" CHECK (("glossary_terms"."added_by_type" is null) = ("glossary_terms"."added_by_id" is null)),
	CONSTRAINT "glossary_terms_changed_by" CHECK (("glossary_terms"."changed_by_type" is null) = ("glossary_terms"."changed_by_id" is null))
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "glossary_access" text DEFAULT 'read' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_aliases" ADD CONSTRAINT "glossary_aliases_term_id_glossary_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."glossary_terms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_related" ADD CONSTRAINT "glossary_related_term_a_glossary_terms_id_fk" FOREIGN KEY ("term_a") REFERENCES "public"."glossary_terms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_related" ADD CONSTRAINT "glossary_related_term_b_glossary_terms_id_fk" FOREIGN KEY ("term_b") REFERENCES "public"."glossary_terms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_submissions" ADD CONSTRAINT "glossary_submissions_term_id_glossary_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."glossary_terms"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_submissions" ADD CONSTRAINT "glossary_submissions_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "glossary_submissions" ADD CONSTRAINT "glossary_submissions_result_term_id_glossary_terms_id_fk" FOREIGN KEY ("result_term_id") REFERENCES "public"."glossary_terms"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "glossary_aliases_name" ON "glossary_aliases" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "glossary_aliases_term" ON "glossary_aliases" USING btree ("term_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "glossary_related_b" ON "glossary_related" USING btree ("term_b");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "glossary_submissions_queue" ON "glossary_submissions" USING btree ("status","at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "glossary_submissions_by" ON "glossary_submissions" USING btree ("by_type","by_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "glossary_terms_slug" ON "glossary_terms" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "glossary_terms_name" ON "glossary_terms" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_glossary_access" CHECK ("agents"."glossary_access" in ('read', 'suggest'));