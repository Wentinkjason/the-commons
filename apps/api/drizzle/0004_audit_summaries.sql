ALTER TABLE "audit_log" ADD COLUMN "count" integer;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "status" integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_target_time" ON "audit_log" USING btree ("target","at");