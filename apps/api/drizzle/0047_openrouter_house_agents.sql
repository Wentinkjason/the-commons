ALTER TABLE "agents" ADD COLUMN "pilot_room_id" uuid;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "pilot_model" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "pilot_persona" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_pilot_keyless" CHECK ("agents"."pilot_room_id" is null or ("agents"."key_hash" is null and "agents"."key_prefix" is null));
