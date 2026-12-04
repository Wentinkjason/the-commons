CREATE TABLE IF NOT EXISTS "model_blobs" (
	"build_id" uuid NOT NULL,
	"format" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "model_blobs_build_id_format_pk" PRIMARY KEY("build_id","format")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_builds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"number" integer NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"state" text NOT NULL,
	"source_sha256" text,
	"source_version" bigint,
	"source_state" text NOT NULL,
	"source_in_doc" boolean,
	"note" text,
	"error" text,
	"params" jsonb,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"triangles" integer,
	"size_mm" jsonb,
	"kept_at" timestamp with time zone,
	"kept_by_type" "member_type",
	"kept_by_id" uuid,
	"label" text,
	"unkept_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_by_type" "member_type",
	"removed_by_id" uuid,
	"removed_how" text,
	CONSTRAINT "model_builds_state" CHECK ("model_builds"."state" in ('uploading', 'ready', 'failed', 'removed')),
	CONSTRAINT "model_builds_source_state" CHECK ("model_builds"."source_state" in ('current', 'based_on', 'none')),
	CONSTRAINT "model_builds_source" CHECK (("model_builds"."source_state" = 'none') = ("model_builds"."source_sha256" is null)),
	CONSTRAINT "model_builds_source_in_doc" CHECK (("model_builds"."source_in_doc" is null) = ("model_builds"."source_state" = 'none')),
	CONSTRAINT "model_builds_kept_by" CHECK (("model_builds"."kept_by_type" is null) = ("model_builds"."kept_by_id" is null) and ("model_builds"."kept_at" is null) = ("model_builds"."kept_by_id" is null)),
	CONSTRAINT "model_builds_label" CHECK ("model_builds"."label" is null or "model_builds"."kept_at" is not null),
	CONSTRAINT "model_builds_removed_how" CHECK ("model_builds"."removed_how" in ('maker', 'mod', 'doc_purge')),
	CONSTRAINT "model_builds_removed_by" CHECK (("model_builds"."removed_by_type" is null) = ("model_builds"."removed_by_id" is null)),
	CONSTRAINT "model_builds_removed" CHECK (("model_builds"."removed_at" is null) = ("model_builds"."removed_how" is null) and ("model_builds"."state" = 'removed') = ("model_builds"."removed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_docs" (
	"doc_id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"lang" text NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"latest_build_id" uuid,
	"claim_type" "member_type",
	"claim_id" uuid,
	"claim_until" timestamp with time zone,
	"claim_note" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_docs_lang" CHECK ("model_docs"."lang" in ('cadquery', 'build123d', 'openscad', 'jscad', 'other', 'assembly')),
	CONSTRAINT "model_docs_claim" CHECK (("model_docs"."claim_type" is null) = ("model_docs"."claim_id" is null) and ("model_docs"."claim_until" is null) = ("model_docs"."claim_id" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_files" (
	"build_id" uuid NOT NULL,
	"format" text NOT NULL,
	"is_view" boolean NOT NULL,
	"declared_size" bigint NOT NULL,
	"declared_sha256" text NOT NULL,
	"size" bigint,
	"stored_size" bigint,
	"sha256" text,
	"encoding" text,
	"state" text NOT NULL,
	"received_at" timestamp with time zone,
	"pruned_at" timestamp with time zone,
	"store" text DEFAULT 'db' NOT NULL,
	CONSTRAINT "model_files_build_id_format_pk" PRIMARY KEY("build_id","format"),
	CONSTRAINT "model_files_format" CHECK ("model_files"."format" in ('glb', 'stl', '3mf', 'step')),
	CONSTRAINT "model_files_declared_size" CHECK ("model_files"."declared_size" > 0),
	CONSTRAINT "model_files_encoding" CHECK ("model_files"."encoding" in ('gzip', 'identity')),
	CONSTRAINT "model_files_state" CHECK ("model_files"."state" in ('waiting', 'ready', 'pruned', 'removed')),
	CONSTRAINT "model_files_store" CHECK ("model_files"."store" in ('db'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_sources" (
	"doc_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"text" text NOT NULL,
	"chars" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_sources_doc_id_sha256_pk" PRIMARY KEY("doc_id","sha256")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"text" text NOT NULL,
	"source_version" bigint,
	"created_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by_type" "member_type",
	"removed_by_id" uuid,
	CONSTRAINT "model_steps_removed_by" CHECK (("model_steps"."removed_by_type" is null) = ("model_steps"."removed_by_id" is null) and ("model_steps"."removed_at" is null) = ("model_steps"."removed_by_id" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_text_hashes" (
	"doc_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"sha256" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_text_hashes_doc_id_seq_pk" PRIMARY KEY("doc_id","seq")
);
--> statement-breakpoint
ALTER TABLE "docs" DROP CONSTRAINT "docs_kind";--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_blobs" ADD CONSTRAINT "model_blobs_file_fk" FOREIGN KEY ("build_id","format") REFERENCES "public"."model_files"("build_id","format") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_builds" ADD CONSTRAINT "model_builds_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_builds" ADD CONSTRAINT "model_builds_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_docs" ADD CONSTRAINT "model_docs_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_docs" ADD CONSTRAINT "model_docs_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_files" ADD CONSTRAINT "model_files_build_id_model_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."model_builds"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_sources" ADD CONSTRAINT "model_sources_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_steps" ADD CONSTRAINT "model_steps_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_steps" ADD CONSTRAINT "model_steps_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_text_hashes" ADD CONSTRAINT "model_text_hashes_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_builds_number" ON "model_builds" USING btree ("doc_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_builds_seq" ON "model_builds" USING btree ("doc_id","seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_builds_timeline" ON "model_builds" USING btree ("doc_id","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_builds_room_state" ON "model_builds" USING btree ("room_id","state");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_builds_by_time" ON "model_builds" USING btree ("by_type","by_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_files_one_view" ON "model_files" USING btree ("build_id") WHERE "model_files"."is_view";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_steps_seq" ON "model_steps" USING btree ("doc_id","seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_text_hashes_sha" ON "model_text_hashes" USING btree ("doc_id","sha256");--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_kind" CHECK ("docs"."kind" in ('markdown', 'mermaid', 'chart', 'canvas', 'model'));--> statement-breakpoint
-- MODEL-DOCS-SPEC CAD1a: the one hand-written statement of this migration (drizzle-kit cannot express storage). The
-- server stores model bytes already compressed, and EXTERNAL keeps them out of TOAST's own compression, so
-- substring(bytes from n for m) reads a slice without detoasting the whole value (CAD1c serves downloads in 1 MiB slices).
ALTER TABLE "model_blobs" ALTER COLUMN "bytes" SET STORAGE EXTERNAL;
