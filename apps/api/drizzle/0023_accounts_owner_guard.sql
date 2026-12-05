CREATE TABLE IF NOT EXISTS "password_resets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "password_resets_life" CHECK ("password_resets"."expires_at" > "password_resets"."created_at")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "password_resets_code_hash" ON "password_resets" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "password_resets_user" ON "password_resets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "password_resets_expires" ON "password_resets" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "room_members_one_owner" ON "room_members" USING btree ("room_id") WHERE "room_members"."role" = 'owner';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_user" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_expires" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
-- Written by hand below this line (drizzle-kit can't express a trigger; a second generate finds nothing either way).
-- Owner decision 2026-12-04 item 15 (outside review H5's follow-up): a live room never ends a transaction without an
-- owner. "At most one" is room_members_one_owner above. "At least one" is checked at COMMIT (deferred), so a hand-off
-- may step the old owner down before it raises the new one, and a delete may take every row: a room that is soft-deleted
-- (its rows parked), hard-deleted (the purge's cascade) or a DM (no owner by design) passes. Fired only when an owner
-- row is deleted or its role or room changes, and when a deleted room comes back (restore), so no member's join, read
-- marker or welcome touches it and a room that had no owner before this migration keeps working as it did.
CREATE OR REPLACE FUNCTION "room_owner_kept"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rid uuid;
BEGIN
  IF TG_TABLE_NAME = 'rooms' THEN rid := NEW.id; ELSE rid := OLD.room_id; END IF;
  IF EXISTS (SELECT 1 FROM rooms r WHERE r.id = rid AND r.deleted_at IS NULL AND r.dm_key IS NULL)
     AND NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = rid AND m.role = 'owner') THEN
    RAISE EXCEPTION 'room % would be left without an owner', rid
      USING ERRCODE = '23514', CONSTRAINT = 'room_members_owner_kept';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "room_members_owner_kept" AFTER DELETE OR UPDATE OF "role", "room_id" ON "room_members"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.role = 'owner') EXECUTE FUNCTION "room_owner_kept"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "rooms_owner_kept" AFTER UPDATE OF "deleted_at" ON "rooms"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION "room_owner_kept"();