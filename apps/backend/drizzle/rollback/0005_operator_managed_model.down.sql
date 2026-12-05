-- Documented Rollback Script for Migration 0005 (operator_managed_model)
-- WARNING: Execute ONLY when rolling back application code to pre-Phase-1 release.
-- Preserves all historical tenants, locations, services, campaigns, private_feedback, users, and tenant_memberships rows.

DELETE FROM "sessions" s
WHERE s."active_tenant_id" IS NULL
   OR NOT EXISTS (
     SELECT 1 FROM "tenant_memberships" tm
     WHERE tm."user_id" = s."user_id"
       AND tm."tenant_id" = s."active_tenant_id"
   );

ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "check_tenant_status";
ALTER TABLE "subscriptions" DROP CONSTRAINT IF EXISTS "check_ai_monthly_quota_non_negative";
ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS "sessions_active_tenant_id_tenants_id_fk";

ALTER TABLE "sessions" ALTER COLUMN "active_tenant_id" SET NOT NULL;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_tenant_id_tenants_id_fk"
  FOREIGN KEY ("active_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_active_tenant_id_tenant_memberships_user_id_tenant_id_fk"
  FOREIGN KEY ("user_id","active_tenant_id") REFERENCES "public"."tenant_memberships"("user_id","tenant_id") ON DELETE cascade ON UPDATE no action;

DROP INDEX IF EXISTS "idx_tenant_ai_usage_month";
DROP INDEX IF EXISTS "idx_admin_audit_action";
DROP INDEX IF EXISTS "idx_admin_audit_tenant_created";
DROP INDEX IF EXISTS "idx_admin_audit_created_at";

DROP TABLE IF EXISTS "tenant_ai_usage_monthly";
DROP TABLE IF EXISTS "admin_audit_logs";

ALTER TABLE "users" DROP COLUMN IF EXISTS "last_login_at";
ALTER TABLE "users" DROP COLUMN IF EXISTS "is_active";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "operator_notes";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "owner_contact_phone";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "owner_contact_email";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "owner_contact_name";
ALTER TABLE "subscriptions" DROP COLUMN IF EXISTS "amount_inr";
ALTER TABLE "subscriptions" DROP COLUMN IF EXISTS "billing_notes";
ALTER TABLE "subscriptions" DROP COLUMN IF EXISTS "ai_monthly_quota";
