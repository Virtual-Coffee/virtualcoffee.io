CREATE TYPE "partner_event_type" AS ENUM('created', 'link_rotated', 'link_disabled', 'link_enabled');--> statement-breakpoint
CREATE TYPE "partner_quota_reason" AS ENUM('grant', 'adjust', 'redeem');--> statement-breakpoint
ALTER TYPE "application_event_type" ADD VALUE 'partner_joined';--> statement-breakpoint
ALTER TYPE "application_event_type" ADD VALUE 'partner_promoted';--> statement-breakpoint
ALTER TYPE "application_source" ADD VALUE 'partner_invite';--> statement-breakpoint
CREATE TABLE "partner" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"code" text NOT NULL UNIQUE,
	"disabled_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "partner_event" (
	"id" uuid PRIMARY KEY,
	"partner_id" uuid NOT NULL,
	"actor_user_id" text,
	"type" "partner_event_type" NOT NULL,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "partner_quota_ledger" (
	"id" uuid PRIMARY KEY,
	"partner_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"reason" "partner_quota_reason" NOT NULL,
	"application_id" uuid,
	"actor_user_id" text,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_quota_ledger_reason_keys" CHECK (("reason" = 'redeem' AND "application_id" IS NOT NULL)
				OR ("reason" <> 'redeem' AND "application_id" IS NULL)),
	CONSTRAINT "partner_quota_ledger_sign_by_reason" CHECK (("reason" = 'grant' AND "delta" > 0)
				OR ("reason" = 'redeem' AND "delta" = -1)
				OR ("reason" = 'adjust' AND "delta" <> 0))
);
--> statement-breakpoint
ALTER TABLE "membership_application" ADD COLUMN "partner_id" uuid;--> statement-breakpoint
CREATE INDEX "partner_event_partner_id_idx" ON "partner_event" ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partner_quota_ledger_redeem_idx" ON "partner_quota_ledger" ("application_id") WHERE reason = 'redeem';--> statement-breakpoint
CREATE INDEX "partner_quota_ledger_partner_id_idx" ON "partner_quota_ledger" ("partner_id");--> statement-breakpoint
ALTER TABLE "membership_application" ADD CONSTRAINT "membership_application_partner_id_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "partner" ADD CONSTRAINT "partner_created_by_user_id_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "partner_event" ADD CONSTRAINT "partner_event_partner_id_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "partner_event" ADD CONSTRAINT "partner_event_actor_user_id_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "partner_quota_ledger" ADD CONSTRAINT "partner_quota_ledger_partner_id_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "partner_quota_ledger" ADD CONSTRAINT "partner_quota_ledger_actor_user_id_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "partner_quota_ledger" ADD CONSTRAINT "partner_quota_ledger_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "membership_application"("id") ON DELETE RESTRICT;