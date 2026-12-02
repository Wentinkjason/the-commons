CREATE TABLE IF NOT EXISTS "parked_room_members" (
	"room_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"role" "room_role" NOT NULL,
	"permissions" jsonb NOT NULL,
	"last_read_message_id" uuid,
	"joined_at" timestamp with time zone NOT NULL,
	CONSTRAINT "parked_room_members_room_id_member_type_member_id_pk" PRIMARY KEY("room_id","member_type","member_id")
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "parked_room_members" ADD CONSTRAINT "parked_room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "rooms" ADD CONSTRAINT "rooms_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rooms_deleted" ON "rooms" USING btree ("deleted_by","deleted_at");