ALTER TABLE "rooms" ADD COLUMN "dm_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rooms_dm_key" ON "rooms" USING btree ("dm_key");