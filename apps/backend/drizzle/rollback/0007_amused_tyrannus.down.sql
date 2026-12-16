-- Rollback Script for Migration 0007 (business AI profile fields)
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "check_preferred_language";
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "check_brand_voice";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "restricted_claims";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "custom_ai_instructions";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "preferred_language";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "brand_voice";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "business_description";
ALTER TABLE "tenants" DROP COLUMN IF EXISTS "business_category";
