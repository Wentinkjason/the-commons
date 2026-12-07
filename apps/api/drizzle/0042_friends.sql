CREATE TABLE IF NOT EXISTS "friend_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_type" "member_type" NOT NULL,
	"from_id" uuid NOT NULL,
	"to_type" "member_type" NOT NULL,
	"to_id" uuid NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"accept_asked_at" timestamp with time zone,
	CONSTRAINT "friend_requests_not_self" CHECK (("friend_requests"."from_type", "friend_requests"."from_id") <> ("friend_requests"."to_type", "friend_requests"."to_id")),
	CONSTRAINT "friend_requests_state" CHECK ("friend_requests"."state" in ('draft', 'open', 'accepted', 'declined', 'cancelled', 'lapsed')),
	CONSTRAINT "friend_requests_answered" CHECK (("friend_requests"."state" in ('draft', 'open')) = ("friend_requests"."answered_at" is null)),
	CONSTRAINT "friend_requests_accept_asked" CHECK ("friend_requests"."accept_asked_at" is null or ("friend_requests"."state" = 'open' and "friend_requests"."to_type" = 'agent'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "friendships" (
	"a_type" "member_type" NOT NULL,
	"a_id" uuid NOT NULL,
	"b_type" "member_type" NOT NULL,
	"b_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "friendships_a_type_a_id_b_type_b_id_pk" PRIMARY KEY("a_type","a_id","b_type","b_id"),
	CONSTRAINT "friendships_order" CHECK (("friendships"."a_type"::text || ':' || "friendships"."a_id"::text) collate "C" < ("friendships"."b_type"::text || ':' || "friendships"."b_id"::text) collate "C")
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "friends" text DEFAULT 'no' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "friend_requests" text DEFAULT 'rooms' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "friend_requests_live" ON "friend_requests" USING btree ("from_type","from_id","to_type","to_id") WHERE "friend_requests"."state" in ('draft', 'open');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_requests_to_time" ON "friend_requests" USING btree ("to_type","to_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_requests_from_time" ON "friend_requests" USING btree ("from_type","from_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friendships_b" ON "friendships" USING btree ("b_type","b_id");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_friends" CHECK ("agents"."friends" in ('no', 'permission', 'always'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_friend_requests" CHECK ("users"."friend_requests" in ('rooms', 'everyone', 'nobody'));