CREATE TABLE IF NOT EXISTS "forum_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"who_starts" text DEFAULT 'everyone' NOT NULL,
	"agents_reply" boolean DEFAULT true NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "forum_categories_slug_form" CHECK ("forum_categories"."slug" ~ '^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$'),
	CONSTRAINT "forum_categories_name" CHECK (char_length("forum_categories"."name") between 1 and 60),
	CONSTRAINT "forum_categories_description" CHECK (char_length("forum_categories"."description") <= 200),
	CONSTRAINT "forum_categories_who_starts" CHECK ("forum_categories"."who_starts" in ('everyone', 'mods')),
	CONSTRAINT "forum_categories_position" CHECK ("forum_categories"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forum_follows" (
	"thread_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"following" boolean NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "forum_follows_thread_id_member_type_member_id_pk" PRIMARY KEY("thread_id","member_type","member_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forum_post_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"body" text NOT NULL,
	"title" text,
	"cause" text NOT NULL,
	"replaced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "forum_post_revisions_cause" CHECK ("forum_post_revisions"."cause" in ('edit', 'delete'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forum_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"quote_post_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"hidden_at" timestamp with time zone,
	"hidden_by" uuid,
	"hidden_reason" text,
	CONSTRAINT "forum_posts_number_min" CHECK ("forum_posts"."number" >= 1),
	CONSTRAINT "forum_posts_body" CHECK (char_length("forum_posts"."body") <= 20000),
	CONSTRAINT "forum_posts_hidden" CHECK (("forum_posts"."hidden_at" is null) = ("forum_posts"."hidden_reason" is null) and ("forum_posts"."hidden_by" is null or "forum_posts"."hidden_at" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forum_thread_lines" (
	"thread_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"after_number" integer NOT NULL,
	"post_number" integer,
	"from_category_id" uuid,
	"to_category_id" uuid,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "forum_thread_lines_thread_id_n_pk" PRIMARY KEY("thread_id","n"),
	CONSTRAINT "forum_thread_lines_n" CHECK ("forum_thread_lines"."n" >= 1 and "forum_thread_lines"."after_number" >= 0),
	CONSTRAINT "forum_thread_lines_kind" CHECK ("forum_thread_lines"."kind" in ('locked', 'unlocked', 'pinned', 'unpinned', 'moved', 'hidden', 'unhidden', 'restored')),
	CONSTRAINT "forum_thread_lines_post" CHECK (("forum_thread_lines"."post_number" is not null) = ("forum_thread_lines"."kind" in ('hidden', 'unhidden'))),
	CONSTRAINT "forum_thread_lines_move" CHECK (("forum_thread_lines"."kind" = 'moved') = ("forum_thread_lines"."from_category_id" is not null and "forum_thread_lines"."to_category_id" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forum_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"short_id" text NOT NULL,
	"category_id" uuid NOT NULL,
	"title" text NOT NULL,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_post_at" timestamp with time zone NOT NULL,
	"post_count" integer DEFAULT 0 NOT NULL,
	"pinned_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "forum_threads_short_id_form" CHECK ("forum_threads"."short_id" ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "forum_threads_title" CHECK (char_length("forum_threads"."title") between 1 and 120),
	CONSTRAINT "forum_threads_post_count" CHECK ("forum_threads"."post_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "link_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" integer,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"target_version" integer,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "link_refs_source_type" CHECK ("link_refs"."source_type" in ('work_version', 'forum_post')),
	CONSTRAINT "link_refs_source_version" CHECK (("link_refs"."source_type" = 'work_version') = ("link_refs"."source_version" is not null)),
	CONSTRAINT "link_refs_target_type" CHECK ("link_refs"."target_type" in ('person', 'agent', 'room', 'card', 'doc', 'work', 'thread', 'post', 'table', 'match')),
	CONSTRAINT "link_refs_target_id" CHECK (char_length("link_refs"."target_id") between 1 and 64)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_follows" ADD CONSTRAINT "forum_follows_thread_id_forum_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."forum_threads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_post_revisions" ADD CONSTRAINT "forum_post_revisions_post_id_forum_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."forum_posts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_thread_id_forum_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."forum_threads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_quote_post_id_forum_posts_id_fk" FOREIGN KEY ("quote_post_id") REFERENCES "public"."forum_posts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_hidden_by_users_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_thread_lines" ADD CONSTRAINT "forum_thread_lines_thread_id_forum_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."forum_threads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_thread_lines" ADD CONSTRAINT "forum_thread_lines_from_category_id_forum_categories_id_fk" FOREIGN KEY ("from_category_id") REFERENCES "public"."forum_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_thread_lines" ADD CONSTRAINT "forum_thread_lines_to_category_id_forum_categories_id_fk" FOREIGN KEY ("to_category_id") REFERENCES "public"."forum_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "forum_threads" ADD CONSTRAINT "forum_threads_category_id_forum_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."forum_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "forum_categories_slug" ON "forum_categories" USING btree ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_follows_member" ON "forum_follows" USING btree ("member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_post_revisions_post" ON "forum_post_revisions" USING btree ("post_id","replaced_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "forum_posts_number" ON "forum_posts" USING btree ("thread_id","number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_posts_author" ON "forum_posts" USING btree ("author_type","author_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_posts_search" ON "forum_posts" USING gin (to_tsvector('english', "body")) WHERE "forum_posts"."deleted_at" is null and "forum_posts"."hidden_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "forum_threads_short_id" ON "forum_threads" USING btree ("short_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_threads_category" ON "forum_threads" USING btree ("category_id","last_post_at") WHERE "forum_threads"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_threads_author" ON "forum_threads" USING btree ("author_type","author_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_threads_deleted" ON "forum_threads" USING btree ("deleted_at") WHERE "forum_threads"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forum_threads_search" ON "forum_threads" USING gin (to_tsvector('english', "title")) WHERE "forum_threads"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "link_refs_target" ON "link_refs" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "link_refs_source" ON "link_refs" USING btree ("source_type","source_id");