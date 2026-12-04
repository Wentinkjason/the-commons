CREATE TABLE IF NOT EXISTS "match_events" (
	"match_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"actor_type" "member_type" NOT NULL,
	"actor_id" uuid NOT NULL,
	"value" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "match_events_match_id_n_pk" PRIMARY KEY("match_id","n"),
	CONSTRAINT "match_events_n" CHECK ("match_events"."n" >= 1),
	CONSTRAINT "match_events_kind" CHECK ("match_events"."kind" in ('visibility')),
	CONSTRAINT "match_events_value" CHECK ("match_events"."kind" <> 'visibility' or "match_events"."value" in ('players', 'public'))
);
--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "opened_by_agent" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "match_events" ADD CONSTRAINT "match_events_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tables_opened_by_agent" ON "tables" USING btree ("opened_by_agent") WHERE "tables"."opened_by_agent" is not null;