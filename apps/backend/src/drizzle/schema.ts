import {
  pgTable,
  uuid,
  varchar,
  boolean,
  timestamp,
  unique,
  foreignKey,
  index,
  uniqueIndex,
  integer,
  check,
  smallint,
  text,
  primaryKey,
  jsonb,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// 1. Users
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    fullName: varchar('full_name', { length: 100 }).notNull(),
    isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_users_email').on(table.email)]
);

// 2. Tenants
export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: varchar('slug', { length: 100 }).notNull().unique(),
    displayName: varchar('display_name', { length: 150 }).notNull(),
    logoUrl: varchar('logo_url', { length: 512 }),
    brandColor: varchar('brand_color', { length: 7 }).default('#2563EB'),
    businessCategory: varchar('business_category', { length: 80 }),
    businessDescription: varchar('business_description', { length: 500 }),
    brandVoice: varchar('brand_voice', { length: 30 }).notNull().default('friendly_professional'),
    preferredLanguage: varchar('preferred_language', { length: 10 }).notNull().default('en'),
    customAiInstructions: varchar('custom_ai_instructions', { length: 1000 }),
    restrictedClaims: varchar('restricted_claims', { length: 1000 }),
    status: varchar('status', { length: 30 }).notNull().default('active'),
    ownerContactName: varchar('owner_contact_name', { length: 100 }),
    ownerContactEmail: varchar('owner_contact_email', { length: 255 }),
    ownerContactPhone: varchar('owner_contact_phone', { length: 30 }),
    operatorNotes: text('operator_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_tenants_slug').on(table.slug),
    check('check_tenant_status', sql`${table.status} IN ('active', 'suspended', 'canceled')`),
    check(
      'check_brand_voice',
      sql`${table.brandVoice} IN ('friendly_professional', 'professional', 'friendly', 'premium', 'casual', 'warm_casual')`
    ),
    check(
      'check_preferred_language',
      sql`${table.preferredLanguage} ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$'`
    ),
  ]
);

// 3. Tenant Memberships (Preserved historical association table; decoupled from operator session/authz)
export const tenantMemberships = pgTable(
  'tenant_memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: varchar('role', { length: 30 }).notNull().default('owner'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('unique_user_tenant').on(table.userId, table.tenantId),
    index('idx_memberships_tenant').on(table.tenantId),
  ]
);

// 4. Subscriptions & AI Quota Tracking per Business
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .unique()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    plan: varchar('plan', { length: 50 }).notNull().default('pilot_free'),
    status: varchar('status', { length: 30 }).notNull().default('active'),
    aiMonthlyQuota: integer('ai_monthly_quota').notNull().default(200),
    billingNotes: text('billing_notes'),
    amountInr: integer('amount_inr'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('check_ai_monthly_quota_non_negative', sql`${table.aiMonthlyQuota} >= 0`),
  ]
);

// 5. Sessions (Authenticated Platform Operator Sessions)
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: varchar('token_hash', { length: 64 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activeTenantId: uuid('active_tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sessions_user').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

// 6. Locations (Physical Business Branches)
export const locations = pgTable(
  'locations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 150 }).notNull(),
    address: varchar('address', { length: 255 }),
    city: varchar('city', { length: 100 }),
    state: varchar('state', { length: 100 }),
    postalCode: varchar('postal_code', { length: 20 }),
    phone: varchar('phone', { length: 30 }),
    googleReviewUrl: varchar('google_review_url', { length: 1024 }),
    isPrimary: boolean('is_primary').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Composite unique constraint required for composite FK target from services
    unique('unique_tenant_location').on(table.tenantId, table.id),
    index('idx_locations_tenant').on(table.tenantId),
    // Partial unique index: at most one location per tenant can be primary
    uniqueIndex('unique_tenant_primary_location')
      .on(table.tenantId)
      .where(sql`${table.isPrimary} = true`),
    // Check constraint: an inactive location cannot be primary
    check('check_primary_active', sql`${table.isPrimary} = false OR ${table.isActive} = true`),
  ]
);

// 7. Services (Location-Scoped Service Catalogue)
export const services = pgTable(
  'services',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 255 }),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Composite foreign key to enforce location belongs to the same tenant at DB level
    foreignKey({
      columns: [table.tenantId, table.locationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete('cascade'),
    unique('unique_tenant_location_service').on(table.tenantId, table.locationId, table.id),
    index('idx_services_location').on(table.locationId),
    index('idx_services_tenant').on(table.tenantId),
  ]
);

// 8. QR Campaigns (Physical Location-Scoped Campaigns)
export const qrCampaigns = pgTable(
  'qr_campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    code: varchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('unique_campaign_code').on(table.code),
    unique('unique_tenant_location_campaign').on(table.tenantId, table.locationId, table.id),
    check('check_campaign_status', sql`${table.status} IN ('active', 'inactive', 'revoked')`),
    foreignKey({
      columns: [table.tenantId, table.locationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete('cascade'),
    index('idx_qr_campaigns_code').on(table.code),
    index('idx_qr_campaigns_location').on(table.locationId),
    index('idx_qr_campaigns_tenant').on(table.tenantId),
  ]
);

// 9. Ephemeral Sessions (Short-Lived Anonymous Customer Interaction Sessions)
export const ephemeralSessions = pgTable(
  'ephemeral_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    campaignId: uuid('campaign_id').notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    issuedCode: varchar('issued_code', { length: 32 }).notNull(),
    feedbackSubmittedAt: timestamp('feedback_submitted_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    generationsRemaining: smallint('generations_remaining').notNull().default(3),
    generationLockToken: uuid('generation_lock_token'),
    generationLockUntil: timestamp('generation_lock_until', { withTimezone: true }),
  },
  (table) => [
    unique('unique_ephemeral_token_hash').on(table.tokenHash),
    unique('unique_ephemeral_session_composite').on(table.tenantId, table.locationId, table.campaignId, table.id),
    foreignKey({
      columns: [table.tenantId, table.locationId, table.campaignId],
      foreignColumns: [qrCampaigns.tenantId, qrCampaigns.locationId, qrCampaigns.id],
    }).onDelete('cascade'),
    index('idx_ephemeral_sessions_expires_at').on(table.expiresAt),
    check('check_generations_remaining_bounds', sql`${table.generationsRemaining} >= 0 AND ${table.generationsRemaining} <= 3`),
  ]
);

// 10. Private Feedback (Direct Customer-to-Merchant Operational Feedback)
export const privateFeedback = pgTable(
  'private_feedback',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    campaignId: uuid('campaign_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    rating: smallint('rating').notNull(),
    feedbackText: text('feedback_text'),
    customerContact: varchar('customer_contact', { length: 100 }),
    consentGiven: boolean('consent_given').notNull(),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull().defaultNow(),
    consentVersion: varchar('consent_version', { length: 20 }).notNull().default('v1.0'),
    status: varchar('status', { length: 20 }).notNull().default('new'),
    clientSubmissionId: varchar('client_submission_id', { length: 64 }),
    payloadFingerprint: varchar('payload_fingerprint', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('unique_session_private_feedback').on(table.sessionId),
    unique('unique_tenant_location_feedback').on(table.tenantId, table.locationId, table.id),
    uniqueIndex('unique_campaign_client_submission_id')
      .on(table.campaignId, table.clientSubmissionId)
      .where(sql`${table.clientSubmissionId} IS NOT NULL`),
    check('check_feedback_rating', sql`${table.rating} >= 1 AND ${table.rating} <= 5`),
    check('check_feedback_text_length', sql`${table.feedbackText} IS NULL OR (char_length(trim(${table.feedbackText})) >= 3 AND char_length(${table.feedbackText}) <= 1000)`),
    check('check_consent_affirmative', sql`${table.consentGiven} = true`),
    check('check_feedback_status', sql`${table.status} IN ('new', 'reviewed', 'archived')`),
    foreignKey({
      columns: [table.tenantId, table.locationId, table.campaignId, table.sessionId],
      foreignColumns: [ephemeralSessions.tenantId, ephemeralSessions.locationId, ephemeralSessions.campaignId, ephemeralSessions.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.locationId, table.campaignId],
      foreignColumns: [qrCampaigns.tenantId, qrCampaigns.locationId, qrCampaigns.id],
    }).onDelete('cascade'),
    index('idx_private_feedback_tenant_created').on(table.tenantId, table.createdAt),
    index('idx_private_feedback_location').on(table.locationId),
  ]
);

// 11. Private Feedback Services (Association Table with Submission-Time Service Snapshot)
export const privateFeedbackServices = pgTable(
  'private_feedback_services',
  {
    feedbackId: uuid('feedback_id').notNull(),
    serviceId: uuid('service_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    locationId: uuid('location_id').notNull(),
    serviceNameSnapshot: varchar('service_name_snapshot', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.feedbackId, table.serviceId] }),
    foreignKey({
      columns: [table.tenantId, table.locationId, table.feedbackId],
      foreignColumns: [privateFeedback.tenantId, privateFeedback.locationId, privateFeedback.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.locationId, table.serviceId],
      foreignColumns: [services.tenantId, services.locationId, services.id],
    }).onDelete('cascade'),
  ]
);

// 12. Ephemeral Session Drafts (Multi-Attempt Idempotency Cache)
export const ephemeralSessionDrafts = pgTable(
  'ephemeral_session_drafts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => ephemeralSessions.id, { onDelete: 'cascade' }),
    clientDraftId: varchar('client_draft_id', { length: 64 }).notNull(),
    payloadFingerprint: varchar('payload_fingerprint', { length: 64 }).notNull(),
    draftText: text('draft_text').notNull(),
    generationsRemainingAtSettlement: smallint('generations_remaining_at_settlement').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('unique_session_client_draft').on(table.sessionId, table.clientDraftId),
    check(
      'check_settlement_remaining_bounds',
      sql`${table.generationsRemainingAtSettlement} >= 0 AND ${table.generationsRemainingAtSettlement} <= 2`
    ),
  ]
);

// 13. Admin Audit Logs (Append-Only Operator Security & Lifecycle Audit Trail)
export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: varchar('actor_email', { length: 255 }).notNull(),
    action: varchar('action', { length: 80 }).notNull(),
    targetTenantId: uuid('target_tenant_id'),
    targetEntityType: varchar('target_entity_type', { length: 40 }),
    targetEntityId: uuid('target_entity_id'),
    metadata: jsonb('metadata'),
    ipAddress: varchar('ip_address', { length: 45 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_admin_audit_created_at').on(table.createdAt),
    index('idx_admin_audit_tenant_created').on(table.targetTenantId, table.createdAt),
    index('idx_admin_audit_action').on(table.action),
  ]
);

// 14. Tenant AI Monthly Usage (Aggregate Non-PII Quota Tracking)
export const tenantAiUsageMonthly = pgTable(
  'tenant_ai_usage_monthly',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    monthKey: varchar('month_key', { length: 7 }).notNull(),
    draftsGenerated: integer('drafts_generated').notNull().default(0),
    insufficientContextCount: integer('insufficient_context_count').notNull().default(0),
    guardrailRejectedCount: integer('guardrail_rejected_count').notNull().default(0),
    quotaBlockedCount: integer('quota_blocked_count').notNull().default(0),
    sessionsCreated: integer('sessions_created').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.monthKey] }),
    index('idx_tenant_ai_usage_month').on(table.monthKey),
  ]
);

// 15. Tenant AI Quota Reservations (Durable Crash-Recoverable Pre-Provider Reservations)
export const tenantAiQuotaReservations = pgTable(
  'tenant_ai_quota_reservations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    monthKey: varchar('month_key', { length: 7 }).notNull(),
    sessionId: uuid('session_id').references(() => ephemeralSessions.id, { onDelete: 'set null' }),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_quota_res_tenant_month_active').on(
      table.tenantId,
      table.monthKey,
      table.status,
      table.expiresAt
    ),
    index('idx_quota_res_active_expires')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'active'`),
    check(
      'check_quota_reservation_status',
      sql`${table.status} IN ('active', 'consumed', 'released', 'expired')`
    ),
  ]
);

