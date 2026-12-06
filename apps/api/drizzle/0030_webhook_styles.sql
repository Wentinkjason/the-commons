ALTER TABLE "agent_webhook_notices" DROP CONSTRAINT "agent_webhook_notices_state";--> statement-breakpoint
ALTER TABLE "agent_webhooks" DROP CONSTRAINT "agent_webhooks_pause_reason";--> statement-breakpoint
ALTER TABLE "agent_webhook_notices" ADD COLUMN "session_url" text;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "style" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "header_name" text;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "header_value_sealed" text;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "header_hint" text;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "gap_sec" integer DEFAULT 300 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD COLUMN "last_wake_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_webhook_notices" ADD CONSTRAINT "agent_webhook_notices_session_url" CHECK ("agent_webhook_notices"."session_url" is null or ("agent_webhook_notices"."session_url" like 'https://claude.ai/code/session_%' and char_length("agent_webhook_notices"."session_url") <= 200));--> statement-breakpoint
ALTER TABLE "agent_webhook_notices" ADD CONSTRAINT "agent_webhook_notices_state" CHECK ("agent_webhook_notices"."state" in ('queued', 'sending', 'retry', 'delivered', 'failed', 'skipped', 'superseded', 'uncertain'));--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_style" CHECK ("agent_webhooks"."style" in ('standard', 'claude_routine', 'header'));--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_style_fields" CHECK (case "agent_webhooks"."style"
    when 'standard' then "agent_webhooks"."header_name" is null and "agent_webhooks"."header_value_sealed" is null and "agent_webhooks"."header_hint" is null
    when 'claude_routine' then "agent_webhooks"."header_name" is null and "agent_webhooks"."header_value_sealed" is not null and "agent_webhooks"."header_hint" is not null
    else "agent_webhooks"."header_name" is not null and "agent_webhooks"."header_value_sealed" is not null and "agent_webhooks"."header_hint" is not null end);--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_header_hint" CHECK ("agent_webhooks"."header_hint" is null or char_length("agent_webhooks"."header_hint") <= 4);--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_gap" CHECK ("agent_webhooks"."gap_sec" between 120 and 3600);--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_pause_reason" CHECK ("agent_webhooks"."pause_reason" is null or "agent_webhooks"."pause_reason" in ('failing', 'gone', 'token'));