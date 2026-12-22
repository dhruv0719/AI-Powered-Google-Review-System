import crypto from 'node:crypto';
import { sql, eq } from 'drizzle-orm';
import { AiAssistantConstants, ErrorCodes, LANGUAGE_TAG_REGEX } from '@review-system/shared';
import {
  ephemeralSessions,
  ephemeralSessionDrafts,
  tenants,
  locations,
  qrCampaigns,
} from '../drizzle/schema.js';
import { getEnv } from '../config/env.js';
import { prepareFeedbackForGeneration } from './feedback_preparation.js';

export type TenantUsageMetric =
  | 'insufficient_context'
  | 'guardrail_rejected'
  | 'quota_blocked'
  | 'sessions_created';

export function getCurrentMonthKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/**
 * Atomically increments a non-PII monthly telemetry/quota counter for a tenant.
 * Billable draft quota (`drafts_generated`) is reserved atomically before provider invocation
 * via `reserveTenantMonthlySlot` and released via `releaseTenantMonthlySlot` if settlement is not reached.
 */
export async function incrementTenantUsageCounter(
  dbOrTx: any,
  tenantId: string,
  monthKey: string,
  metric: TenantUsageMetric
): Promise<void> {
  if (metric === 'insufficient_context') {
    await dbOrTx.execute(sql`
      INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, insufficient_context_count, updated_at)
      VALUES (${tenantId}, ${monthKey}, 1, clock_timestamp())
      ON CONFLICT (tenant_id, month_key) DO UPDATE
      SET insufficient_context_count = tenant_ai_usage_monthly.insufficient_context_count + 1,
          updated_at = clock_timestamp();
    `);
    return;
  }

  if (metric === 'guardrail_rejected') {
    await dbOrTx.execute(sql`
      INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, guardrail_rejected_count, updated_at)
      VALUES (${tenantId}, ${monthKey}, 1, clock_timestamp())
      ON CONFLICT (tenant_id, month_key) DO UPDATE
      SET guardrail_rejected_count = tenant_ai_usage_monthly.guardrail_rejected_count + 1,
          updated_at = clock_timestamp();
    `);
    return;
  }

  if (metric === 'quota_blocked') {
    await dbOrTx.execute(sql`
      INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, quota_blocked_count, updated_at)
      VALUES (${tenantId}, ${monthKey}, 1, clock_timestamp())
      ON CONFLICT (tenant_id, month_key) DO UPDATE
      SET quota_blocked_count = tenant_ai_usage_monthly.quota_blocked_count + 1,
          updated_at = clock_timestamp();
    `);
    return;
  }

  await dbOrTx.execute(sql`
    INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, sessions_created, updated_at)
    VALUES (${tenantId}, ${monthKey}, 1, clock_timestamp())
    ON CONFLICT (tenant_id, month_key) DO UPDATE
    SET sessions_created = tenant_ai_usage_monthly.sessions_created + 1,
        updated_at = clock_timestamp();
  `);
}

// --- Error Classes ---

export class AiValidationError extends Error {
  public readonly code = ErrorCodes.VALIDATION_ERROR;
  public readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'AiValidationError';
  }
}

export class FeatureDisabledError extends Error {
  public readonly code = ErrorCodes.FEATURE_DISABLED;
  public readonly status = 503;
  constructor(message = 'AI review assistant is currently disabled') {
    super(message);
    this.name = 'FeatureDisabledError';
  }
}

export class InvalidSessionError extends Error {
  public readonly code = ErrorCodes.INVALID_SESSION;
  public readonly status = 401;
  constructor(message = 'Session has expired or is invalid. Please refresh the page.') {
    super(message);
    this.name = 'InvalidSessionError';
  }
}

export class TenantSuspendedError extends Error {
  public readonly code = ErrorCodes.TENANT_SUSPENDED;
  public readonly status = 403;
  constructor(message = 'This business is currently unavailable.') {
    super(message);
    this.name = 'TenantSuspendedError';
  }
}

export class CampaignInactiveError extends Error {
  public readonly code = ErrorCodes.CAMPAIGN_INACTIVE;
  public readonly status = 400;
  constructor(message = 'This review campaign is currently inactive.') {
    super(message);
    this.name = 'CampaignInactiveError';
  }
}

export class GoogleReviewUrlRequiredError extends Error {
  public readonly code = ErrorCodes.GOOGLE_REVIEW_URL_REQUIRED;
  public readonly status = 400;
  constructor(message = 'A valid Google Review URL must be configured for this location.') {
    super(message);
    this.name = 'GoogleReviewUrlRequiredError';
  }
}

export class QuotaExceededError extends Error {
  public readonly code = ErrorCodes.QUOTA_EXCEEDED;
  public readonly status = 429;
  constructor(message = 'Draft generation quota exceeded for this session') {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export class ConcurrentGenerationError extends Error {
  public readonly code = ErrorCodes.CONCURRENT_GENERATION_IN_PROGRESS;
  public readonly status = 409;
  constructor(message = 'A review draft generation is already in progress for this session') {
    super(message);
    this.name = 'ConcurrentGenerationError';
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = ErrorCodes.IDEMPOTENCY_KEY_REUSE_PAYLOAD_MISMATCH;
  public readonly status = 409;
  constructor(message = 'Client draft ID was already submitted with different input parameters') {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export class LeaseLostError extends Error {
  public readonly code = 'LEASE_LOST';
  public readonly status = 409;
  constructor(message = 'Generation lease was lost or expired before settlement') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

export class OutputGuardrailError extends Error {
  public readonly code = ErrorCodes.OUTPUT_GUARDRAIL_FAILED;
  public readonly status = 422;
  constructor(message: string, public readonly reasonCode?: string) {
    super(message);
    this.name = 'OutputGuardrailError';
  }
}

// --- Helper Functions ---

/**
 * Validates and canonicalizes the requested language code.
 * Omitted or undefined defaults to 'en'.
 * Null, non-string, empty, whitespace-only, invalid length, or malformed tags are rejected.
 */
export function canonicalizeLanguage(language: unknown): string {
  if (language === undefined) {
    return AiAssistantConstants.DEFAULT_LANGUAGE;
  }
  if (typeof language !== 'string') {
    throw new AiValidationError('Language code must be a string when provided');
  }
  const trimmed = language.trim().toLowerCase();
  if (trimmed.length < 2 || trimmed.length > 10) {
    throw new AiValidationError('Language code must be between 2 and 10 characters');
  }
  if (!LANGUAGE_TAG_REGEX.test(trimmed)) {
    throw new AiValidationError(
      'Language code must be a valid code such as en, hi, gu, en-US, or hi-Latn'
    );
  }
  return trimmed;
}

export interface SessionContext {
  sessionId: string;
  tenantId: string;
  tenantName: string;
  locationId: string;
  locationName: string;
  campaignId: string;
  generationsRemaining: number;
  businessCategory: string | null;
  businessDescription: string | null;
  brandVoice: string;
  preferredLanguage: string;
  customAiInstructions: string | null;
  restrictedClaims: string | null;
}

export interface ReplayCheckResult {
  isReplay: boolean;
  replaySuppressed?: boolean;
  draft?: string;
  generationsRemaining: number;
  sessionContext?: SessionContext;
}

/**
 * Checks session existence, business validity, and idempotency cache in a single non-locking query.
 *
 * Replays cannot bypass:
 * - Session expiry
 * - Tenant suspension
 * - Location deactivation or missing Google Review URL
 * - Campaign revocation / inactive status
 *
 * Campaign rotation preserves valid sessions (status remains 'active').
 */
export async function checkSessionAndReplay(
  db: any,
  sessionId: string,
  clientDraftId: string,
  payloadFingerprint: string,
  monthKey: string = getCurrentMonthKey(),
  compatiblePayloadFingerprints: readonly string[] = [],
  feedback?: string | null,
  requestedLanguage?: string
): Promise<ReplayCheckResult> {
  const rows = await db.execute(sql`
    SELECT 
      d.id AS draft_id,
      d.payload_fingerprint,
      d.draft_text,
      s.id AS session_id,
      s.tenant_id,
      s.location_id,
      s.campaign_id,
      s.expires_at,
      s.generations_remaining,
      t.display_name AS tenant_name,
      t.status AS tenant_status,
      t.business_category,
      t.business_description,
      t.brand_voice,
      t.preferred_language,
      t.custom_ai_instructions,
      t.restricted_claims,
      l.name AS location_name,
      l.is_active AS location_is_active,
      l.google_review_url,
      c.status AS campaign_status
    FROM ephemeral_sessions s
    JOIN tenants t ON t.id = s.tenant_id
    JOIN locations l ON l.id = s.location_id AND l.tenant_id = s.tenant_id
    JOIN qr_campaigns c
      ON c.id = s.campaign_id
      AND c.tenant_id = s.tenant_id
      AND c.location_id = s.location_id
    LEFT JOIN ephemeral_session_drafts d 
      ON d.session_id = s.id AND d.client_draft_id = ${clientDraftId}
    WHERE s.id = ${sessionId}
    LIMIT 1;
  `);

  const row = (rows.rows || rows)[0];
  if (!row) {
    throw new InvalidSessionError('Customer session not found');
  }

  // 1. Session Expiry Check
  const expiresAt = new Date(row.expires_at);
  if (expiresAt.getTime() <= Date.now()) {
    throw new InvalidSessionError('Session has expired. Please refresh the page.');
  }

  // 2. Tenant Status Check
  if (row.tenant_status !== 'active') {
    throw new TenantSuspendedError('This business is currently unavailable.');
  }

  // 3. Location Validity Check
  if (!row.location_is_active) {
    throw new CampaignInactiveError('This review campaign is currently inactive.');
  }
  if (!row.google_review_url || String(row.google_review_url).trim() === '') {
    throw new GoogleReviewUrlRequiredError('A valid Google Review URL must be configured for this location.');
  }

  // 4. Campaign Status Check (Active, even if code rotated)
  if (row.campaign_status !== 'active') {
    throw new CampaignInactiveError('This review campaign is currently inactive.');
  }

  // 5. Draft Idempotency Replay Check
  const currentQuota = Number(row.generations_remaining);
  const sessionContext: SessionContext = {
    sessionId: row.session_id,
    tenantId: row.tenant_id,
    tenantName: String(row.tenant_name || ''),
    locationId: row.location_id,
    locationName: String(row.location_name || ''),
    campaignId: row.campaign_id,
    generationsRemaining: currentQuota,
    businessCategory: row.business_category ? String(row.business_category) : null,
    businessDescription: row.business_description ? String(row.business_description) : null,
    brandVoice: String(row.brand_voice || 'friendly_professional'),
    preferredLanguage: String(row.preferred_language || 'en'),
    customAiInstructions: row.custom_ai_instructions
      ? String(row.custom_ai_instructions)
      : null,
    restrictedClaims: row.restricted_claims ? String(row.restricted_claims) : null,
  };

  if (row.draft_id) {
    const acceptedFingerprints = new Set<string>([
      payloadFingerprint,
      ...compatiblePayloadFingerprints,
    ]);
    if (!acceptedFingerprints.has(String(row.payload_fingerprint))) {
      throw new IdempotencyConflictError();
    }

    const feedbackPreparation = prepareFeedbackForGeneration({
      feedback,
      requestedLanguage,
      tenantPreferredLanguage: sessionContext.preferredLanguage,
      targetContext: {
        tenantName: sessionContext.tenantName,
        locationName: sessionContext.locationName,
      },
    });

    if (feedbackPreparation.outcome === 'validation_error') {
      throw new AiValidationError(feedbackPreparation.message);
    }

    if (feedbackPreparation.outcome === 'insufficient_context') {
      // A legacy draft exists for this idempotency key, but the retried feedback
      // is not eligible under the shared preparation pipeline. Return the session
      // context so the orchestrator can reject it without replaying or consuming quota.
      return {
        isReplay: false,
        replaySuppressed: true,
        generationsRemaining: currentQuota,
        sessionContext,
      };
    }

    if (feedbackPreparation.outcome === 'ready') {
      return {
        isReplay: true,
        draft: row.draft_text,
        generationsRemaining: currentQuota,
        sessionContext,
      };
    }

    // Fail closed if a future preparation outcome is not explicitly replay-eligible.
    return {
      isReplay: false,
      replaySuppressed: true,
      generationsRemaining: currentQuota,
      sessionContext,
    };
  }

  // 6. Session Quota Pre-check for new draft
  if (currentQuota <= 0) {
    throw new QuotaExceededError();
  }

  // 7. Tenant Monthly AI Quota Fast Pre-check (replays already bypassed above; authoritative atomic reservation happens in reserveTenantMonthlySlot)
  const monthlyRows = await db.execute(sql`
    SELECT
      s.ai_monthly_quota,
      COALESCE(u.drafts_generated, 0) AS drafts_generated,
      (
        SELECT COUNT(*)::int
        FROM tenant_ai_quota_reservations r
        WHERE r.tenant_id = t.id
          AND r.month_key = ${monthKey}
          AND r.status = 'active'
          AND r.expires_at > clock_timestamp()
      ) AS active_reservations
    FROM tenants t
    LEFT JOIN subscriptions s ON s.tenant_id = t.id
    LEFT JOIN tenant_ai_usage_monthly u
      ON u.tenant_id = t.id AND u.month_key = ${monthKey}
    WHERE t.id = ${row.tenant_id}
    LIMIT 1;
  `);
  const monthlyRow = (monthlyRows.rows || monthlyRows)[0];
  const effectiveMonthlyQuota =
    monthlyRow?.ai_monthly_quota !== undefined && monthlyRow?.ai_monthly_quota !== null
      ? Number(monthlyRow.ai_monthly_quota)
      : getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;
  const currentMonthlyDrafts = Number(monthlyRow?.drafts_generated ?? 0);
  const activeReservations = Number(monthlyRow?.active_reservations ?? 0);

  if (effectiveMonthlyQuota <= 0 || currentMonthlyDrafts + activeReservations >= effectiveMonthlyQuota) {
    await incrementTenantUsageCounter(db, row.tenant_id, monthKey, 'quota_blocked').catch(() => {});
    throw new QuotaExceededError('Monthly AI generation quota exceeded for this business');
  }

  return {
    isReplay: false,
    generationsRemaining: currentQuota,
    sessionContext,
  };
}

/**
 * Phase 1: Reserves an atomic 30-second lease using clock_timestamp().
 * Uses AiAssistantConstants.LOCK_LEASE_DURATION_SECONDS as the single source of truth.
 */
export async function reserveSessionLease(
  db: any,
  sessionId: string,
  lockToken: string
): Promise<{ generationsRemaining: number }> {
  const leaseSecs = AiAssistantConstants.LOCK_LEASE_DURATION_SECONDS;

  const result = await db.execute(sql`
    UPDATE ephemeral_sessions
    SET generation_lock_token = ${lockToken},
        generation_lock_until = clock_timestamp() + make_interval(secs => ${leaseSecs})
    WHERE id = ${sessionId}
      AND generations_remaining > 0
      AND expires_at > clock_timestamp()
      AND (generation_lock_until IS NULL OR generation_lock_until <= clock_timestamp())
    RETURNING id, generations_remaining;
  `);

  const updatedRow = (result.rows || result)[0];
  if (updatedRow) {
    return { generationsRemaining: Number(updatedRow.generations_remaining) };
  }

  // If 0 rows were updated, determine specific rejection reason
  const checkResult = await db.execute(sql`
    SELECT expires_at, generations_remaining, generation_lock_until
    FROM ephemeral_sessions
    WHERE id = ${sessionId};
  `);
  const sessionRow = (checkResult.rows || checkResult)[0];
  if (!sessionRow) {
    throw new InvalidSessionError('Customer session not found');
  }

  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    throw new InvalidSessionError('Session has expired. Please refresh the page.');
  }

  if (Number(sessionRow.generations_remaining) <= 0) {
    throw new QuotaExceededError();
  }

  // Lock must be active
  throw new ConcurrentGenerationError();
}

/**
 * Fenced lease release for normal failure paths (provider timeout, provider error, guardrail failure).
 * Fenced with dual predicate: generation_lock_token = $lockToken AND generation_lock_until > clock_timestamp().
 * Returns the session's live remaining quota from PostgreSQL.
 */
export async function releaseSessionLease(
  db: any,
  sessionId: string,
  lockToken: string
): Promise<number> {
  const result = await db.execute(sql`
    UPDATE ephemeral_sessions
    SET generation_lock_token = NULL,
        generation_lock_until = NULL
    WHERE id = ${sessionId}
      AND generation_lock_token = ${lockToken}
      AND generation_lock_until > clock_timestamp()
    RETURNING generations_remaining;
  `);

  const row = (result.rows || result)[0];
  if (row) {
    return Number(row.generations_remaining);
  }

  // If 0 rows updated (e.g. lease expired or taken over), read current live quota safely
  const queryResult = await db.execute(sql`
    SELECT generations_remaining
    FROM ephemeral_sessions
    WHERE id = ${sessionId};
  `);
  const sessionRow = (queryResult.rows || queryResult)[0];
  return sessionRow ? Number(sessionRow.generations_remaining) : 0;
}

export interface ReserveMonthlySlotOptions {
  reservationId?: string;
  sessionId?: string | null;
  ttlSeconds?: number;
}

export interface ReserveMonthlySlotResult {
  reservationId: string;
  monthKey: string;
  expiresAt: string;
  draftsGenerated: number;
  activeReservations: number;
  effectiveMonthlyQuota: number;
}

/**
 * Atomically reserves 1 monthly AI generation slot BEFORE calling the upstream provider
 * by inserting a bounded, crash-recoverable row into `tenant_ai_quota_reservations`.
 *
 * Uses `FOR UPDATE` on `(tenant_id, month_key)` in `tenant_ai_usage_monthly` so concurrent
 * requests for the same tenant & UTC month serialize cleanly, inline-recover expired
 * abandoned reservations for that tenant/month, and enforce:
 *   `drafts_generated + active_unexpired_reservations < effectiveMonthlyQuota`.
 */
export async function reserveTenantMonthlySlot(
  db: any,
  tenantId: string,
  monthKey: string,
  options?: ReserveMonthlySlotOptions
): Promise<ReserveMonthlySlotResult> {
  const reservationId = options?.reservationId ?? crypto.randomUUID();
  const sessionId = options?.sessionId ?? null;
  const ttlSeconds = Math.max(0, options?.ttlSeconds ?? AiAssistantConstants.LOCK_LEASE_DURATION_SECONDS);

  const outcome = await db.transaction(async (tx: any) => {
    const tRows = await tx.execute(sql`
      SELECT id, status FROM tenants WHERE id = ${tenantId} FOR SHARE;
    `);
    const tenant = (tRows.rows || tRows)[0];
    if (!tenant || tenant.status !== 'active') {
      return { status: 'suspended' as const };
    }

    await tx.execute(sql`
      INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, drafts_generated, updated_at)
      VALUES (${tenantId}, ${monthKey}, 0, clock_timestamp())
      ON CONFLICT (tenant_id, month_key) DO NOTHING;
    `);

    // Serialize quota checks & reservations for this (tenant, monthKey)
    const usageLockRows = await tx.execute(sql`
      SELECT drafts_generated
      FROM tenant_ai_usage_monthly
      WHERE tenant_id = ${tenantId}
        AND month_key = ${monthKey}
      FOR UPDATE;
    `);
    const currentDrafts = Number((usageLockRows.rows || usageLockRows)[0]?.drafts_generated ?? 0);

    // Inline idempotent crash recovery for expired abandoned reservations in this (tenant, monthKey)
    await tx.execute(sql`
      UPDATE tenant_ai_quota_reservations
      SET status = 'expired',
          resolved_at = clock_timestamp()
      WHERE tenant_id = ${tenantId}
        AND month_key = ${monthKey}
        AND status = 'active'
        AND expires_at <= clock_timestamp();
    `);

    const subRows = await tx.execute(sql`
      SELECT ai_monthly_quota
      FROM subscriptions
      WHERE tenant_id = ${tenantId}
      FOR SHARE;
    `);
    const subRow = (subRows.rows || subRows)[0];
    const effectiveMonthlyQuota =
      subRow?.ai_monthly_quota !== undefined && subRow?.ai_monthly_quota !== null
        ? Number(subRow.ai_monthly_quota)
        : getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;

    if (effectiveMonthlyQuota <= 0) {
      await tx.execute(sql`
        UPDATE tenant_ai_usage_monthly
        SET quota_blocked_count = quota_blocked_count + 1,
            updated_at = clock_timestamp()
        WHERE tenant_id = ${tenantId}
          AND month_key = ${monthKey};
      `);
      return { status: 'quota_exceeded' as const, effectiveMonthlyQuota };
    }

    const activeRows = await tx.execute(sql`
      SELECT COUNT(*)::int AS active_count
      FROM tenant_ai_quota_reservations
      WHERE tenant_id = ${tenantId}
        AND month_key = ${monthKey}
        AND status = 'active'
        AND expires_at > clock_timestamp();
    `);
    const activeCount = Number((activeRows.rows || activeRows)[0]?.active_count ?? 0);

    if (currentDrafts + activeCount >= effectiveMonthlyQuota) {
      await tx.execute(sql`
        UPDATE tenant_ai_usage_monthly
        SET quota_blocked_count = quota_blocked_count + 1,
            updated_at = clock_timestamp()
        WHERE tenant_id = ${tenantId}
          AND month_key = ${monthKey};
      `);
      return { status: 'quota_exceeded' as const, effectiveMonthlyQuota };
    }

    const insertRes = await tx.execute(sql`
      INSERT INTO tenant_ai_quota_reservations (
        id,
        tenant_id,
        month_key,
        session_id,
        status,
        expires_at,
        created_at
      ) VALUES (
        ${reservationId},
        ${tenantId},
        ${monthKey},
        ${sessionId},
        'active',
        clock_timestamp() + make_interval(secs => ${ttlSeconds}),
        clock_timestamp()
      )
      RETURNING id, expires_at;
    `);
    const insertedRow = (insertRes.rows || insertRes)[0];

    return {
      status: 'reserved' as const,
      reservationId: String(insertedRow.id),
      monthKey,
      expiresAt: new Date(insertedRow.expires_at).toISOString(),
      draftsGenerated: currentDrafts,
      activeReservations: activeCount + 1,
      effectiveMonthlyQuota,
    };
  });

  if (outcome.status === 'suspended') {
    throw new TenantSuspendedError('This business is currently unavailable.');
  }
  if (outcome.status === 'quota_exceeded') {
    throw new QuotaExceededError('Monthly AI generation quota exceeded for this business');
  }

  return {
    reservationId: outcome.reservationId,
    monthKey: outcome.monthKey,
    expiresAt: outcome.expiresAt,
    draftsGenerated: outcome.draftsGenerated,
    activeReservations: outcome.activeReservations,
    effectiveMonthlyQuota: outcome.effectiveMonthlyQuota,
  };
}

/**
 * Idempotently releases an active monthly quota reservation on handled failure paths.
 * Scoped to `(reservationId, tenantId, status = 'active')` so duplicate releases or
 * cross-tenant interference cannot occur and completed `drafts_generated` is untouched.
 */
export async function releaseTenantMonthlySlot(
  db: any,
  tenantId: string,
  reservationId: string
): Promise<{ released: boolean; monthKey: string | null }> {
  const result = await db.execute(sql`
    UPDATE tenant_ai_quota_reservations
    SET status = 'released',
        resolved_at = clock_timestamp()
    WHERE id = ${reservationId}
      AND tenant_id = ${tenantId}
      AND status = 'active'
    RETURNING month_key;
  `);
  const row = (result.rows || result)[0];
  return {
    released: Boolean(row),
    monthKey: row?.month_key ?? null,
  };
}

/**
 * Idempotent crash-recovery sweep for abandoned expired AI quota reservations.
 * Transitions `status = 'active' AND expires_at <= clock_timestamp()` to `'expired'`.
 * Safe to invoke concurrently or repeatedly: cannot release the same reservation twice,
 * cannot affect active reservations, and never mutates other tenants' quotas.
 */
export async function recoverExpiredQuotaReservations(
  db: any,
  options?: { tenantId?: string }
): Promise<{ recoveredCount: number; recoveredIds: string[] }> {
  const result = options?.tenantId
    ? await db.execute(sql`
        WITH candidates AS (
          SELECT id
          FROM tenant_ai_quota_reservations
          WHERE tenant_id = ${options.tenantId}
            AND status = 'active'
            AND expires_at <= clock_timestamp()
          ORDER BY id
          FOR UPDATE SKIP LOCKED
        )
        UPDATE tenant_ai_quota_reservations r
        SET status = 'expired',
            resolved_at = clock_timestamp()
        FROM candidates
        WHERE r.id = candidates.id
          AND r.status = 'active'
        RETURNING r.id;
      `)
    : await db.execute(sql`
        WITH candidates AS (
          SELECT id
          FROM tenant_ai_quota_reservations
          WHERE status = 'active'
            AND expires_at <= clock_timestamp()
          ORDER BY id
          FOR UPDATE SKIP LOCKED
        )
        UPDATE tenant_ai_quota_reservations r
        SET status = 'expired',
            resolved_at = clock_timestamp()
        FROM candidates
        WHERE r.id = candidates.id
          AND r.status = 'active'
        RETURNING r.id;
      `);

  const rows = result.rows || result;
  const recoveredIds = Array.isArray(rows) ? rows.map((r: any) => String(r.id)) : [];
  return {
    recoveredCount: recoveredIds.length,
    recoveredIds,
  };
}

export interface SettleDraftParams {
  sessionId: string;
  tenantId: string;
  locationId: string;
  campaignId: string;
  lockToken: string;
  expectedQuota: number;
  reservationId: string;
  reservedMonthKey: string;
  clientDraftId: string;
  payloadFingerprint: string;
  draftText: string;
}

/**
 * Phase 2: Atomic Settlement Transaction.
 *
 * Follows strict global monotonic lock hierarchy:
 * Level 1: tenants FOR SHARE
 * Level 2: locations FOR SHARE
 * Level 3: qr_campaigns FOR SHARE
 * Level 4: ephemeral_sessions FOR UPDATE
 *
 * Decrements generations_remaining by exactly 1, clears the lease,
 * inserts into ephemeral_session_drafts, and commits.
 *
 * If draft insert or quota decrement fails, the transaction rolls back completely.
 */
export async function settleDraftGeneration(
  db: any,
  params: SettleDraftParams
): Promise<{ generationsRemaining: number; draftId: string }> {
  return await db.transaction(async (tx: any) => {
    // 1. Lock Tenant (Level 1)
    const tRows = await tx.execute(sql`
      SELECT id, status FROM tenants WHERE id = ${params.tenantId} FOR SHARE;
    `);
    const tenant = (tRows.rows || tRows)[0];
    if (!tenant || tenant.status !== 'active') {
      throw new TenantSuspendedError('This business is currently unavailable.');
    }

    // 2. Lock Location (Level 2)
    const lRows = await tx.execute(sql`
      SELECT id, is_active, google_review_url FROM locations WHERE id = ${params.locationId} FOR SHARE;
    `);
    const loc = (lRows.rows || lRows)[0];
    if (!loc || !loc.is_active) {
      throw new CampaignInactiveError('This review campaign is currently inactive.');
    }
    if (!loc.google_review_url || String(loc.google_review_url).trim() === '') {
      throw new GoogleReviewUrlRequiredError('A valid Google Review URL must be configured for this location.');
    }

    // 3. Lock Campaign (Level 3)
    const cRows = await tx.execute(sql`
      SELECT id, status FROM qr_campaigns WHERE id = ${params.campaignId} FOR SHARE;
    `);
    const camp = (cRows.rows || cRows)[0];
    if (!camp || camp.status !== 'active') {
      throw new CampaignInactiveError('This review campaign is currently inactive.');
    }

    // 4. Lock Session (Level 4)
    const sRows = await tx.execute(sql`
      SELECT id, expires_at, generations_remaining, generation_lock_token, generation_lock_until
      FROM ephemeral_sessions
      WHERE id = ${params.sessionId}
      FOR UPDATE;
    `);
    const session = (sRows.rows || sRows)[0];
    if (!session) {
      throw new InvalidSessionError('Customer session not found');
    }

    if (new Date(session.expires_at).getTime() <= Date.now()) {
      throw new InvalidSessionError('Session has expired. Please refresh the page.');
    }

    if (session.generation_lock_token !== params.lockToken) {
      throw new LeaseLostError('Generation lease was claimed by another worker');
    }

    if (new Date(session.generation_lock_until).getTime() <= Date.now()) {
      throw new LeaseLostError('Generation lease has expired');
    }

    const currentQuota = Number(session.generations_remaining);
    if (currentQuota !== params.expectedQuota || currentQuota <= 0) {
      throw new QuotaExceededError();
    }

    // 5. Fenced Quota Decrement & Lease Clearance
    const updateResult = await tx.execute(sql`
      UPDATE ephemeral_sessions
      SET generations_remaining = generations_remaining - 1,
          generation_lock_token = NULL,
          generation_lock_until = NULL
      WHERE id = ${params.sessionId}
        AND generation_lock_token = ${params.lockToken}
        AND generation_lock_until > clock_timestamp()
        AND generations_remaining = ${params.expectedQuota}
        AND generations_remaining > 0
      RETURNING generations_remaining;
    `);
    const updated = (updateResult.rows || updateResult)[0];
    if (!updated) {
      throw new LeaseLostError('Fenced quota update failed: lease expired or quota mismatch');
    }
    const newGenerationsRemaining = Number(updated.generations_remaining);

    // 6. Atomically consume durable quota reservation & increment completed drafts on pinned UTC monthKey
    await tx.execute(sql`
      SELECT drafts_generated
      FROM tenant_ai_usage_monthly
      WHERE tenant_id = ${params.tenantId}
        AND month_key = ${params.reservedMonthKey}
      FOR UPDATE;
    `);

    const consumedRes = await tx.execute(sql`
      UPDATE tenant_ai_quota_reservations
      SET status = 'consumed',
          resolved_at = clock_timestamp()
      WHERE id = ${params.reservationId}
        AND tenant_id = ${params.tenantId}
        AND month_key = ${params.reservedMonthKey}
        AND status = 'active'
        AND expires_at > clock_timestamp()
      RETURNING id;
    `);
    const consumedRow = (consumedRes.rows || consumedRes)[0];
    if (!consumedRow) {
      throw new LeaseLostError('Monthly quota reservation expired or was already resolved');
    }

    await tx.execute(sql`
      UPDATE tenant_ai_usage_monthly
      SET drafts_generated = drafts_generated + 1,
          updated_at = clock_timestamp()
      WHERE tenant_id = ${params.tenantId}
        AND month_key = ${params.reservedMonthKey};
    `);

    // 7. Atomic Draft Insertion
    const insertResult = await tx.execute(sql`
      INSERT INTO ephemeral_session_drafts (
        id,
        session_id,
        client_draft_id,
        payload_fingerprint,
        draft_text,
        generations_remaining_at_settlement,
        created_at
      ) VALUES (
        gen_random_uuid(),
        ${params.sessionId},
        ${params.clientDraftId},
        ${params.payloadFingerprint},
        ${params.draftText},
        ${newGenerationsRemaining},
        clock_timestamp()
      )
      RETURNING id;
    `);
    const insertedDraft = (insertResult.rows || insertResult)[0];
    if (!insertedDraft) {
      throw new Error('Draft insertion failed');
    }

    return {
      generationsRemaining: newGenerationsRemaining,
      draftId: insertedDraft.id,
    };
  });
}
