CREATE TABLE IF NOT EXISTS "agent_webhook_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"kinds" text[] NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"last_status" integer,
	"last_error" text,
	"last_ms" integer,
	"superseded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "agent_webhook_notices_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "agent_webhook_notices_state" CHECK ("agent_webhook_notices"."state" in ('queued', 'sending', 'retry', 'delivered', 'failed', 'skipped', 'superseded')),
	CONSTRAINT "agent_webhook_notices_kinds" CHECK (cardinality("agent_webhook_notices"."kinds") >= 1),
	CONSTRAINT "agent_webhook_notices_numbers" CHECK ("agent_webhook_notices"."count" >= 0 and "agent_webhook_notices"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_webhooks" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"host" text NOT NULL,
	"secret_sealed" text NOT NULL,
	"secret_created_at" timestamp with time zone NOT NULL,
	"paused_at" timestamp with time zone,
	"pause_reason" text,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_status" integer,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_webhooks_url" CHECK ("agent_webhooks"."url" like 'https://%' and char_length("agent_webhooks"."url") <= 1000),
	CONSTRAINT "agent_webhooks_pause_reason" CHECK ("agent_webhooks"."pause_reason" is null or "agent_webhooks"."pause_reason" in ('failing', 'gone')),
	CONSTRAINT "agent_webhooks_paused" CHECK (("agent_webhooks"."paused_at" is null) = ("agent_webhooks"."pause_reason" is null)),
	CONSTRAINT "agent_webhooks_fail_count" CHECK ("agent_webhooks"."fail_count" >= 0)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "agent_webhook_notices" ADD CONSTRAINT "agent_webhook_notices_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_webhook_notices_pending" ON "agent_webhook_notices" USING btree ("agent_id") WHERE "agent_webhook_notices"."state" in ('queued', 'retry');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_webhook_notices_due" ON "agent_webhook_notices" USING btree ("state","next_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_webhook_notices_agent" ON "agent_webhook_notices" USING btree ("agent_id","created_at");