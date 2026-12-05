-- Rollback Script for Migration 0006 (ai_quota_reservations)
DROP INDEX IF EXISTS "idx_quota_res_active_expires";
DROP INDEX IF EXISTS "idx_quota_res_tenant_month_active";
ALTER TABLE "tenant_ai_quota_reservations" DROP CONSTRAINT IF EXISTS "check_quota_reservation_status";
ALTER TABLE "tenant_ai_quota_reservations" DROP CONSTRAINT IF EXISTS "tenant_ai_quota_reservations_session_id_ephemeral_sessions_id_fk";
ALTER TABLE "tenant_ai_quota_reservations" DROP CONSTRAINT IF EXISTS "tenant_ai_quota_reservations_tenant_id_tenants_id_fk";
DROP TABLE IF EXISTS "tenant_ai_quota_reservations";
