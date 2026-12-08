CREATE TABLE IF NOT EXISTS "profile_corner_media_rooms" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	CONSTRAINT "profile_corner_media_rooms_room_id_unique" UNIQUE("room_id")
);
--> statement-breakpoint
ALTER TABLE "files" DROP CONSTRAINT "files_unit_type";
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corner_media_rooms" ADD CONSTRAINT "profile_corner_media_rooms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "profile_corner_media_rooms" ADD CONSTRAINT "profile_corner_media_rooms_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_unit_type" CHECK ("files"."unit_type" in ('message', 'card', 'comment', 'doc', 'corner'));
