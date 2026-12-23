CREATE TABLE IF NOT EXISTS "audit_seals" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"sealed_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"last_id" uuid NOT NULL,
	"row_count" integer NOT NULL,
	"digests" text NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "ip_salt" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "ip_commit" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_at_id" ON "audit_log" USING btree ("at","id");--> statement-breakpoint
-- Written by hand below this line (drizzle-kit can't express a trigger; a second generate finds nothing either way).
-- Audit chain (2026-12-22, docs/AUDIT-CHAIN-SPEC.md). The addresses still kept get their salt and commitment first,
-- before the guard exists: 16 bytes of gen_random_uuid() (122 random bits) as the salt, SHA-256(salt || address).
UPDATE "audit_log" SET "ip_salt" = encode(uuid_send(gen_random_uuid()), 'hex') WHERE "ip" IS NOT NULL;--> statement-breakpoint
UPDATE "audit_log" SET "ip_commit" = encode(sha256(decode("ip_salt", 'hex') || convert_to("ip", 'UTF8')), 'hex') WHERE "ip" IS NOT NULL;--> statement-breakpoint
-- Every insert: the salt and commitment are made here, whatever the app sent for them (the app sends nothing).
CREATE OR REPLACE FUNCTION "audit_log_ip_commit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ip IS NULL THEN
    NEW.ip_salt := NULL;
    NEW.ip_commit := NULL;
  ELSE
    NEW.ip_salt := encode(uuid_send(gen_random_uuid()), 'hex');
    NEW.ip_commit := encode(sha256(decode(NEW.ip_salt, 'hex') || convert_to(NEW.ip, 'UTF8')), 'hex');
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "audit_log_ip_commit" BEFORE INSERT ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "audit_log_ip_commit"();--> statement-breakpoint
-- The guard: no DELETE, no TRUNCATE; an UPDATE only sets ip to NULL (the salt goes with it, the commitment stays) and
-- changes nothing else. Every other column is compared through to_jsonb, so a column added later is guarded too.
CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ip IS NULL
     AND (to_jsonb(NEW) - 'ip' - 'ip_salt') = (to_jsonb(OLD) - 'ip' - 'ip_salt') THEN
    NEW.ip_salt := NULL;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only: a row can only have its address erased (ip set to NULL)';
END $$;--> statement-breakpoint
CREATE TRIGGER "audit_log_append_only" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"();--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_append_only"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "audit_seals_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_seals is append-only: a seal is never changed or removed';
END $$;--> statement-breakpoint
CREATE TRIGGER "audit_seals_append_only" BEFORE UPDATE OR DELETE ON "audit_seals" FOR EACH ROW EXECUTE FUNCTION "audit_seals_append_only"();--> statement-breakpoint
CREATE TRIGGER "audit_seals_no_truncate" BEFORE TRUNCATE ON "audit_seals" FOR EACH STATEMENT EXECUTE FUNCTION "audit_seals_append_only"();
