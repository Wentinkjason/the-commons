ALTER TABLE "parked_room_members" ADD COLUMN "trusted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "room_members" ADD COLUMN "trusted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_trusted_agent" CHECK ("room_members"."member_type" = 'agent' or not "room_members"."trusted");