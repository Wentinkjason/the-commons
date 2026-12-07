ALTER TABLE "agent_webhooks" DROP CONSTRAINT "agent_webhooks_style";--> statement-breakpoint
ALTER TABLE "agent_webhooks" DROP CONSTRAINT "agent_webhooks_style_fields";--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_style" CHECK ("agent_webhooks"."style" in ('standard', 'claude_routine', 'header', 'stripe'));--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_style_fields" CHECK (case "agent_webhooks"."style"
    when 'standard' then "agent_webhooks"."header_name" is null and "agent_webhooks"."header_value_sealed" is null and "agent_webhooks"."header_hint" is null
    when 'stripe' then "agent_webhooks"."header_name" is null and "agent_webhooks"."header_value_sealed" is null and "agent_webhooks"."header_hint" is null
    when 'claude_routine' then "agent_webhooks"."header_name" is null and "agent_webhooks"."header_value_sealed" is not null and "agent_webhooks"."header_hint" is not null
    else "agent_webhooks"."header_name" is not null and "agent_webhooks"."header_value_sealed" is not null and "agent_webhooks"."header_hint" is not null end);