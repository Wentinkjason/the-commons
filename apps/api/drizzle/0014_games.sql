CREATE TABLE IF NOT EXISTS "match_moves" (
	"match_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"seat" smallint NOT NULL,
	"text" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "match_moves_match_id_n_pk" PRIMARY KEY("match_id","n"),
	CONSTRAINT "match_moves_n" CHECK ("match_moves"."n" >= 1),
	CONSTRAINT "match_moves_text" CHECK (length("match_moves"."text") between 1 and 16)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "match_seats" (
	"match_id" uuid NOT NULL,
	"seat" smallint NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"role" text,
	"accepted_at" timestamp with time zone,
	"draw_offers" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "match_seats_match_id_seat_pk" PRIMARY KEY("match_id","seat"),
	CONSTRAINT "match_seats_seat" CHECK ("match_seats"."seat" >= 0 and "match_seats"."seat" < 16),
	CONSTRAINT "match_seats_role" CHECK ("match_seats"."role" is null or "match_seats"."role" in ('white', 'black', 'setter', 'guesser')),
	CONSTRAINT "match_seats_draw_offers" CHECK ("match_seats"."draw_offers" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"short_id" text NOT NULL,
	"game" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"visibility" text DEFAULT 'players' NOT NULL,
	"speed" text DEFAULT 'correspondence' NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" jsonb NOT NULL,
	"move_hours" integer DEFAULT 48 NOT NULL,
	"move_deadline" timestamp with time zone,
	"turn_number" integer DEFAULT 0 NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"result" jsonb,
	"draw_offer_seat" smallint,
	"created_by_type" "member_type" NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"last_move_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "matches_short_id_form" CHECK ("matches"."short_id" ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
	CONSTRAINT "matches_game" CHECK ("matches"."game" in ('chess')),
	CONSTRAINT "matches_status" CHECK ("matches"."status" in ('invited', 'playing', 'finished', 'declined')),
	CONSTRAINT "matches_visibility" CHECK ("matches"."visibility" in ('players', 'public')),
	CONSTRAINT "matches_speed" CHECK ("matches"."speed" in ('correspondence')),
	CONSTRAINT "matches_turn" CHECK ("matches"."turn_number" >= 0 and "matches"."rev" >= 1),
	CONSTRAINT "matches_result" CHECK (("matches"."result" is not null) = ("matches"."status" = 'finished')),
	CONSTRAINT "matches_finished" CHECK (("matches"."finished_at" is not null) = ("matches"."status" in ('finished', 'declined'))),
	CONSTRAINT "matches_move_hours" CHECK ("matches"."move_hours" in (24, 48, 72, 168)),
	CONSTRAINT "matches_move_deadline" CHECK (("matches"."move_deadline" is not null) = ("matches"."status" = 'playing')),
	CONSTRAINT "matches_accepted" CHECK (("matches"."accepted_at" is null) = ("matches"."status" in ('invited', 'declined'))),
	CONSTRAINT "matches_draw_offer" CHECK ("matches"."draw_offer_seat" is null or "matches"."status" = 'playing')
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "games" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "match_moves" ADD CONSTRAINT "match_moves_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "match_seats" ADD CONSTRAINT "match_seats_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "match_seats_member" ON "match_seats" USING btree ("match_id","member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "match_seats_by_member" ON "match_seats" USING btree ("member_type","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matches_short_id" ON "matches" USING btree ("short_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "matches_public" ON "matches" USING btree ("visibility","status","last_move_at") WHERE "matches"."visibility" = 'public';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "matches_clock" ON "matches" USING btree ("move_deadline") WHERE "matches"."status" = 'playing';--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_games" CHECK ("agents"."games" in ('off', 'owner', 'rooms'));--> statement-breakpoint
-- SPACES-SPEC 4b.4 / G1: the one hand-written statement pair of this migration (drizzle-kit can't write a trigger).
-- Rule 2 in the database, not only in code: a match's record never changes. Every UPDATE and every DELETE of a
-- match_moves row is refused (a cascade from a deleted match too: G1 never deletes a match).
CREATE OR REPLACE FUNCTION "match_moves_frozen"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'match_moves_frozen: a recorded move never changes' USING ERRCODE = '55000';
END $$;
--> statement-breakpoint
CREATE TRIGGER "match_moves_frozen" BEFORE UPDATE OR DELETE ON "match_moves" FOR EACH ROW EXECUTE FUNCTION "match_moves_frozen"();