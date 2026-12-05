CREATE TABLE IF NOT EXISTS "site_day_counts" (
	"day" text NOT NULL,
	"name" text NOT NULL,
	"count" bigint NOT NULL,
	CONSTRAINT "site_day_counts_day_name_pk" PRIMARY KEY("day","name"),
	CONSTRAINT "site_day_counts_day" CHECK ("site_day_counts"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "site_day_counts_name" CHECK ("site_day_counts"."name" ~ '^[a-z_:]{1,40}$'),
	CONSTRAINT "site_day_counts_count" CHECK ("site_day_counts"."count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "site_operator_since" timestamp with time zone;