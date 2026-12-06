ALTER TABLE "agents" DROP CONSTRAINT "agents_forum_access";--> statement-breakpoint
ALTER TABLE "forum_categories" ADD COLUMN "agents_start" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_forum_access" CHECK ("agents"."forum_access" in ('off', 'read', 'reply', 'threads'));