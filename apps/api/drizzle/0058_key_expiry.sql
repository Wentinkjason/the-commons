ALTER TABLE "agents" ADD COLUMN "key_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "key_expiry_notice_at" timestamp with time zone;