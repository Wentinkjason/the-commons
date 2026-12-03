CREATE TABLE IF NOT EXISTS "file_tombstones" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"cause" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "file_tombstones_cause" CHECK ("file_tombstones"."cause" in ('removed', 'expired', 'message', 'room', 'orphan', 'upload'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid,
	"uploader_type" "member_type" NOT NULL,
	"uploader_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"state" text NOT NULL,
	"kind" text,
	"mime" text,
	"name" text,
	"alt" text,
	"declared_size" bigint NOT NULL,
	"received" bigint DEFAULT 0 NOT NULL,
	"size" bigint,
	"sha256" text,
	"width" integer,
	"height" integer,
	"animated" boolean DEFAULT false NOT NULL,
	"store" text DEFAULT 'local' NOT NULL,
	"storage_key" text,
	"thumb_size" integer,
	"thumb_width" integer,
	"thumb_height" integer,
	"thumb_mime" text,
	"unit_type" text,
	"unit_id" uuid,
	"position" smallint,
	"attached_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"touched_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_by_type" "member_type",
	"removed_by_id" uuid,
	"removed_how" text,
	"remove_reason" text,
	"restore_until" timestamp with time zone,
	"purge_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"marker_checked_at" timestamp with time zone,
	"held_at" timestamp with time zone,
	"held_by" uuid,
	"hold_reason" text,
	CONSTRAINT "files_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "files_state" CHECK ("files"."state" in ('uploading', 'checking', 'ready', 'removed', 'purged', 'gone')),
	CONSTRAINT "files_kind" CHECK ("files"."kind" in ('image', 'pdf', 'text', 'other')),
	CONSTRAINT "files_store" CHECK ("files"."store" in ('local', 's3')),
	CONSTRAINT "files_unit_type" CHECK ("files"."unit_type" in ('message', 'card', 'comment', 'doc')),
	CONSTRAINT "files_unit" CHECK (("files"."unit_type" is null) = ("files"."unit_id" is null)),
	CONSTRAINT "files_removed_how" CHECK ("files"."removed_how" in ('uploader', 'mod', 'admin', 'message', 'expired')),
	CONSTRAINT "files_removed_by" CHECK (("files"."removed_by_type" is null) = ("files"."removed_by_id" is null)),
	CONSTRAINT "files_declared_size" CHECK ("files"."declared_size" > 0),
	CONSTRAINT "files_received" CHECK ("files"."received" between 0 and "files"."declared_size")
);
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "file_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "room_agent_state" ADD COLUMN "upload" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "files" ADD CONSTRAINT "files_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "files" ADD CONSTRAINT "files_held_by_users_id_fk" FOREIGN KEY ("held_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_tombstones_due" ON "file_tombstones" USING btree ("due_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_unit_position" ON "files" USING btree ("unit_type","unit_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_room_state" ON "files" USING btree ("room_id","state");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_owner_time" ON "files" USING btree ("owner_user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_unattached" ON "files" USING btree ("uploader_type","uploader_id","room_id") WHERE "files"."unit_id" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_purge_due" ON "files" USING btree ("purge_at") WHERE "files"."state" = 'removed';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_in_flight" ON "files" USING btree ("touched_at") WHERE "files"."state" in ('uploading', 'checking');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "files_marker_due" ON "files" USING btree ("marker_checked_at") WHERE "files"."state" in ('removed', 'purged') or "files"."held_at" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_open_file" ON "reports" USING btree ("file_id") WHERE "reports"."closed_at" is null and "reports"."file_id" is not null;