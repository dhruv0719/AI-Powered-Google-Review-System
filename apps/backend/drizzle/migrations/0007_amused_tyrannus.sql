ALTER TABLE "tenants" ADD COLUMN "business_category" varchar(80);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "business_description" varchar(500);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "brand_voice" varchar(30) DEFAULT 'friendly_professional' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "preferred_language" varchar(10) DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "custom_ai_instructions" varchar(1000);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "restricted_claims" varchar(1000);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "check_brand_voice" CHECK ("tenants"."brand_voice" IN ('friendly_professional', 'professional', 'friendly', 'premium', 'casual', 'warm_casual'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "check_preferred_language" CHECK ("tenants"."preferred_language" ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$');