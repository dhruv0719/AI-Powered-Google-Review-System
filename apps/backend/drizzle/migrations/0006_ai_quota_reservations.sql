CREATE TABLE "tenant_ai_quota_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"month_key" varchar(7) NOT NULL,
	"session_id" uuid,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "check_quota_reservation_status" CHECK ("tenant_ai_quota_reservations"."status" IN ('active', 'consumed', 'released', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "tenant_ai_quota_reservations" ADD CONSTRAINT "tenant_ai_quota_reservations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_ai_quota_reservations" ADD CONSTRAINT "tenant_ai_quota_reservations_session_id_ephemeral_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ephemeral_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_quota_res_tenant_month_active" ON "tenant_ai_quota_reservations" USING btree ("tenant_id","month_key","status","expires_at");--> statement-breakpoint
CREATE INDEX "idx_quota_res_active_expires" ON "tenant_ai_quota_reservations" USING btree ("expires_at") WHERE "tenant_ai_quota_reservations"."status" = 'active';