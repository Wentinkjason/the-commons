CREATE TABLE IF NOT EXISTS "table_arenas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"table_id" uuid NOT NULL,
	"map" text NOT NULL,
	"status" text NOT NULL,
	"state" jsonb NOT NULL,
	"started_by_type" "member_type" NOT NULL,
	"started_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "table_arenas_map" CHECK ("table_arenas"."map" in ('flooded-hall')),
	CONSTRAINT "table_arenas_status" CHECK ("table_arenas"."status" in ('playing', 'won', 'lost', 'ended')),
	CONSTRAINT "table_arenas_state" CHECK (jsonb_typeof("table_arenas"."state") = 'object'),
	CONSTRAINT "table_arenas_finished" CHECK (("table_arenas"."status" = 'playing') = ("table_arenas"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "table_seats" ADD COLUMN "hero" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "table_arenas" ADD CONSTRAINT "table_arenas_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "table_arenas_table" ON "table_arenas" USING btree ("table_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "table_arenas_one_playing" ON "table_arenas" USING btree ("table_id") WHERE "table_arenas"."status" = 'playing';--> statement-breakpoint
ALTER TABLE "table_seats" ADD CONSTRAINT "table_seats_hero" CHECK ("table_seats"."hero" is null or "table_seats"."hero" in ('knight', 'rogue', 'wizard', 'cleric'));