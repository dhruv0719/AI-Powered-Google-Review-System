CREATE TABLE "admin_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid,
	"actor_email" varchar(255) NOT NULL,
	"action" varchar(80) NOT NULL,
	"target_tenant_id" uuid,
	"target_entity_type" varchar(40),
	"target_entity_id" uuid,
	"metadata" jsonb,
	"ip_address" varchar(45),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_ai_usage_monthly" (
	"tenant_id" uuid NOT NULL,
	"month_key" varchar(7) NOT NULL,
	"drafts_generated" integer DEFAULT 0 NOT NULL,
	"insufficient_context_count" integer DEFAULT 0 NOT NULL,
	"guardrail_rejected_count" integer DEFAULT 0 NOT NULL,
	"quota_blocked_count" integer DEFAULT 0 NOT NULL,
	"sessions_created" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_ai_usage_monthly_tenant_id_month_key_pk" PRIMARY KEY("tenant_id","month_key")
);
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_user_id_active_tenant_id_tenant_memberships_user_id_tenant_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_active_tenant_id_tenants_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "active_tenant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "ai_monthly_quota" integer DEFAULT 200 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "billing_notes" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "amount_inr" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "owner_contact_name" varchar(100);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "owner_contact_email" varchar(255);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "owner_contact_phone" varchar(30);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "operator_notes" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_login_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_ai_usage_monthly" ADD CONSTRAINT "tenant_ai_usage_monthly_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_admin_audit_created_at" ON "admin_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_tenant_created" ON "admin_audit_logs" USING btree ("target_tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_action" ON "admin_audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "idx_tenant_ai_usage_month" ON "tenant_ai_usage_monthly" USING btree ("month_key");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_tenant_id_tenants_id_fk" FOREIGN KEY ("active_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "check_ai_monthly_quota_non_negative" CHECK ("subscriptions"."ai_monthly_quota" >= 0);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "check_tenant_status" CHECK ("tenants"."status" IN ('active', 'suspended', 'canceled'));--> statement-breakpoint
UPDATE "tenants" AS t
SET
	"owner_contact_name" = COALESCE(t."owner_contact_name", owner_ref."full_name"),
	"owner_contact_email" = COALESCE(t."owner_contact_email", owner_ref."email")
FROM (
	SELECT DISTINCT ON (tm."tenant_id") tm."tenant_id", u."full_name", u."email"
	FROM "tenant_memberships" tm
	INNER JOIN "users" u ON u."id" = tm."user_id"
	WHERE tm."role" = 'owner'
	ORDER BY tm."tenant_id", tm."created_at" ASC
) AS owner_ref
WHERE t."id" = owner_ref."tenant_id";--> statement-breakpoint
UPDATE "users" SET "is_active" = false WHERE "is_platform_admin" = false;--> statement-breakpoint
DELETE FROM "sessions" WHERE "user_id" IN (SELECT "id" FROM "users" WHERE "is_platform_admin" = false);
