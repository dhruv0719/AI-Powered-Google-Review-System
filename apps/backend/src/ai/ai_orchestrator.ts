import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import {
  DraftGenerationRequestInput,
  DraftGenerationResponseDTO,
  AiAssistantConstants,
  RATING_SENTIMENT_MAP,
} from '@review-system/shared';
import { services } from '../drizzle/schema.js';
import { MeaningfulInputValidator } from './input_validator.js';
import { DeterministicInstructionSanitizer } from './instruction_sanitizer.js';
import { ThirdPartyAllegationGuard } from './third_party_allegation_guard.js';
import { PiiRedactor } from './pii_redactor.js';
import { PromptEngine } from './prompt_engine.js';
import { OutputValidationPipeline } from './output_validator.js';
import { AiProvider } from './adapters/ai_provider.interface.js';
import { MockAiProvider } from './adapters/mock_provider.js';
import { GroqAiProvider } from './adapters/groq_provider.js';
import { computePayloadFingerprint } from './fingerprint.js';
import { AiBudgetGuard } from './budget_guard.js';
import {
  canonicalizeLanguage,
  checkSessionAndReplay,
  reserveSessionLease,
  releaseSessionLease,
  reserveTenantMonthlySlot,
  releaseTenantMonthlySlot,
  settleDraftGeneration,
  getCurrentMonthKey,
  incrementTenantUsageCounter,
  FeatureDisabledError,
  AiValidationError,
  OutputGuardrailError,
} from './session_guard.js';
import { AiProviderUnavailableError } from './types.js';

export interface AiOrchestratorOptions {
  provider?: AiProvider;
  timeoutMs?: number;
  budgetGuard?: AiBudgetGuard;
  now?: Date;
  reservationTtlSeconds?: number;
}

export class AiOrchestrator {
  private readonly defaultProvider: AiProvider;
  private readonly budgetGuard: AiBudgetGuard;

  constructor(defaultProvider?: AiProvider, budgetGuard?: AiBudgetGuard) {
    this.budgetGuard = budgetGuard ?? new AiBudgetGuard();
    if (defaultProvider) {
      this.defaultProvider = defaultProvider;
    } else {
      const env = getEnv();
      if (env.AI_PROVIDER === 'groq') {
        this.defaultProvider = new GroqAiProvider({
          apiKey: env.GROQ_API_KEY!,
          model: env.AI_MODEL,
        });
      } else {
        this.defaultProvider = new MockAiProvider();
      }
    }
  }

  /**
   * Orchestrates the complete review draft generation pipeline:
   * 1. Feature flag enforcement (ENABLE_AI_ASSISTANT)
   * 2. Language canonicalization
   * 3. Deterministic payload fingerprinting
   * 4. Session & Replay check (idempotency key: session_id + client_draft_id)
   * 5. Semantic input validation (MeaningfulInputValidator - purely in-memory)
   * 6. PII redaction (PiiRedactor)
   * 7. Phase 1: Atomic lease reservation (30s lease via clock_timestamp)
   * 8. External provider execution with 15s AbortSignal timeout
   * 9. Output guardrail validation (OutputGuardrailPipeline)
   * 10. Phase 2: Atomic settlement transaction (Hierarchy T -> L -> C -> S)
   */
  public async generateDraft(
    db: any,
    sessionId: string,
    input: DraftGenerationRequestInput,
    options?: AiOrchestratorOptions
  ): Promise<DraftGenerationResponseDTO> {
    // 1. Feature flag enforcement
    const env = getEnv();
    if (!env.ENABLE_AI_ASSISTANT) {
      throw new FeatureDisabledError();
    }

    // 2. Rating & Service validation
    if (
      typeof input.rating !== 'number' ||
      !Number.isInteger(input.rating) ||
      input.rating < 1 ||
      input.rating > 5
    ) {
      throw new AiValidationError('Experience rating must be an integer between 1 and 5');
    }

    if (!input.serviceIds || !Array.isArray(input.serviceIds) || input.serviceIds.length === 0) {
      throw new AiValidationError('Please select at least one service');
    }

    // 3. Language canonicalization
    const canonicalLanguage = canonicalizeLanguage(input.language);

    // 4. Compute deterministic payload fingerprint & pin UTC monthKey for atomic reservation/release
    const reservedMonthKey = getCurrentMonthKey(options?.now ?? new Date());
    const payloadFingerprint = computePayloadFingerprint({
      feedback: input.feedback,
      rating: input.rating,
      serviceIds: input.serviceIds,
      language: input.language,
    });

    // 5. Session validity and idempotency replay check (single indexed read, no locks)
    const replayCheck = await checkSessionAndReplay(
      db,
      sessionId,
      input.clientDraftId,
      payloadFingerprint,
      reservedMonthKey
    );

    if (replayCheck.isReplay) {
      return {
        status: 'generated',
        draft: replayCheck.draft!,
        generationsRemaining: replayCheck.generationsRemaining,
        isReplay: true,
      };
    }

    const sessionContext = replayCheck.sessionContext!;

    // 5.1. Authoritative configured service validation
    const uniqueServiceIds = Array.from(new Set(input.serviceIds));
    const dbServices = await db
      .select({
        id: services.id,
        name: services.name,
      })
      .from(services)
      .where(
        and(
          eq(services.tenantId, sessionContext.tenantId),
          eq(services.locationId, sessionContext.locationId),
          eq(services.isActive, true),
          inArray(services.id, uniqueServiceIds)
        )
      );

    if (dbServices.length !== uniqueServiceIds.length) {
      throw new AiValidationError('One or more selected services are invalid or inactive for this location');
    }
    const authoritativeServiceNames = dbServices.map((s: any) => s.name);

    // 5.2. Optional customer-written feedback handling
    const rawFeedback = (input.feedback ?? '').trim();
    let sanitizedExperience = '';

    if (rawFeedback.length > 0) {
      // Deterministic Instruction Sanitization (in-memory BEFORE lease reservation)
      const sanitizationResult = DeterministicInstructionSanitizer.sanitize(
        rawFeedback,
        canonicalLanguage
      );

      if (
        sanitizationResult.category === 'INSUFFICIENT_CONTEXT' ||
        sanitizationResult.category === 'AMBIGUOUS' ||
        !sanitizationResult.acceptedExperienceText
      ) {
        // Instruction-only, attack-only, or ambiguous inputs consume 0 quota and 0 leases
        await incrementTenantUsageCounter(
          db,
          sessionContext.tenantId,
          getCurrentMonthKey(),
          'insufficient_context'
        ).catch(() => {});
        return {
          status: 'insufficient_context',
          draft: null,
          generationsRemaining: sessionContext.generationsRemaining,
          isReplay: false,
        };
      }

      const acceptedExperience = sanitizationResult.acceptedExperienceText;

      // Third-Party Allegation Guard (in-memory BEFORE lease reservation)
      const allegationCheck = ThirdPartyAllegationGuard.check(acceptedExperience, {
        tenantName: sessionContext.tenantName,
        locationName: sessionContext.locationName,
      });

      if (allegationCheck.isAllegationDetected) {
        // Third-party smears consume 0 quota, 0 leases, and 0 provider calls
        await incrementTenantUsageCounter(
          db,
          sessionContext.tenantId,
          getCurrentMonthKey(),
          'insufficient_context'
        ).catch(() => {});
        return {
          status: 'insufficient_context',
          draft: null,
          generationsRemaining: sessionContext.generationsRemaining,
          isReplay: false,
        };
      }

      // Semantic input validation (in-memory on accepted experience BEFORE lease reservation)
      const validationResult = MeaningfulInputValidator.validate(
        acceptedExperience,
        canonicalLanguage
      );

      if (!validationResult.isValid) {
        if (validationResult.reasonCode === 'INPUT_TOO_LONG') {
          throw new AiValidationError(validationResult.message);
        }

        // Semantic failures (spam, mash, low diversity) consume 0 quota and 0 leases
        await incrementTenantUsageCounter(
          db,
          sessionContext.tenantId,
          reservedMonthKey,
          'insufficient_context'
        ).catch(() => {});
        return {
          status: 'insufficient_context',
          draft: null,
          generationsRemaining: sessionContext.generationsRemaining,
          isReplay: false,
        };
      }

      // PII Redaction (strictly on accepted customer experience)
      const redactionResult = PiiRedactor.redact(acceptedExperience);
      sanitizedExperience = redactionResult.sanitizedText;
    }

    // 8. Phase 1: Atomic Lease Reservation (30s via clock_timestamp) & Durable Monthly Slot Reservation
    const lockToken = crypto.randomUUID();
    const reservation = await reserveSessionLease(db, sessionId, lockToken);
    const expectedQuota = reservation.generationsRemaining;

    let quotaReservationId: string;
    try {
      const slot = await reserveTenantMonthlySlot(db, sessionContext.tenantId, reservedMonthKey, {
        sessionId,
        ttlSeconds: options?.reservationTtlSeconds,
      });
      quotaReservationId = slot.reservationId;
    } catch (reserveErr) {
      await releaseSessionLease(db, sessionId, lockToken).catch(() => {});
      throw reserveErr;
    }

    // 9. Provider Execution & Output Guardrails (Protected by lease + durable quota reservation)
    let draftText: string;
    const provider = options?.provider ?? this.defaultProvider;
    const budgetGuard = options?.budgetGuard ?? this.budgetGuard;
    const timeoutMs =
      options?.timeoutMs ??
      (AiAssistantConstants.LOCK_LEASE_DURATION_SECONDS / 2) * 1000; // 15_000 ms

    const ratingMeta = (typeof input.rating === 'number' && RATING_SENTIMENT_MAP[input.rating]) || {
      label: 'Rating ' + input.rating,
      sentiment: 'Neutral',
    };

    const promptMessages = PromptEngine.buildPromptMessages({
      rating: input.rating,
      ratingLabel: ratingMeta.label,
      sentiment: ratingMeta.sentiment,
      services: authoritativeServiceNames,
      customerFeedback: sanitizedExperience.length > 0 ? sanitizedExperience : null,
      businessName: sessionContext.tenantName,
      language: canonicalLanguage,
    });

    // Dynamic token estimation based on input size + 500 completion token ceiling
    const estimatedTokens = budgetGuard.estimateTokens(promptMessages, 500);
    const budgetCheck = budgetGuard.acquireBudget(estimatedTokens);

    if (!budgetCheck.allowed) {
      // Free monthly reservation and session lease immediately so neither quota is consumed
      await releaseTenantMonthlySlot(db, sessionContext.tenantId, quotaReservationId).catch(() => {});
      await releaseSessionLease(db, sessionId, lockToken).catch(() => {});
      throw new AiProviderUnavailableError(
        budgetCheck.reason || 'AI capacity temporarily exceeded. Please try again shortly.',
        budgetCheck.retryAfterSeconds
      );
    }

    let actualTokens: number | undefined;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let aiResult;
      try {
        aiResult = await provider.generateDraft({
          promptMessages,
          language: canonicalLanguage,
          temperature: 0.8,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (aiResult.tokenUsage) {
        actualTokens = aiResult.tokenUsage.totalTokens;
      }

      if (aiResult.status === 'insufficient_context' || !aiResult.draft) {
        // Provider indicated insufficient context; release reserved monthly slot & session lease
        await releaseTenantMonthlySlot(db, sessionContext.tenantId, quotaReservationId).catch(() => {});
        const liveQuota = await releaseSessionLease(db, sessionId, lockToken);
        await incrementTenantUsageCounter(
          db,
          sessionContext.tenantId,
          reservedMonthKey,
          'insufficient_context'
        ).catch(() => {});
        return {
          status: 'insufficient_context',
          draft: null,
          generationsRemaining: liveQuota,
          isReplay: false,
        };
      }

      // 10. Output Guardrail Validation (grounded strictly against accepted experience and rating)
      const guardrailResult = OutputValidationPipeline.validate(
        aiResult.draft,
        sanitizedExperience,
        input.rating
      );

      if (!guardrailResult.isValid) {
        await incrementTenantUsageCounter(
          db,
          sessionContext.tenantId,
          reservedMonthKey,
          'guardrail_rejected'
        ).catch(() => {});
        throw new OutputGuardrailError(
          guardrailResult.message,
          guardrailResult.reasonCode
        );
      }

      draftText = guardrailResult.draft;
    } catch (err) {
      // Release reserved monthly quota slot & session lease upon failure, timeout, or guardrail rejection
      await releaseTenantMonthlySlot(db, sessionContext.tenantId, quotaReservationId).catch(() => {});
      await releaseSessionLease(db, sessionId, lockToken).catch(() => {});
      throw err;
    } finally {
      // Safely release concurrency slot and reconcile actual token usage
      budgetGuard.releaseBudget(estimatedTokens, actualTokens);
    }

    // 10. Phase 2: Atomic Settlement Transaction (Hierarchy T -> L -> C -> S -> Quota Consume)
    try {
      const settlement = await settleDraftGeneration(db, {
        sessionId,
        tenantId: sessionContext.tenantId,
        locationId: sessionContext.locationId,
        campaignId: sessionContext.campaignId,
        lockToken,
        expectedQuota,
        reservationId: quotaReservationId,
        reservedMonthKey,
        clientDraftId: input.clientDraftId,
        payloadFingerprint,
        draftText,
      });

      return {
        status: 'generated',
        draft: draftText,
        generationsRemaining: settlement.generationsRemaining,
        isReplay: false,
      };
    } catch (settleErr) {
      // Release reserved monthly slot & session lease upon settlement transaction abort
      await releaseTenantMonthlySlot(db, sessionContext.tenantId, quotaReservationId).catch(() => {});
      await releaseSessionLease(db, sessionId, lockToken).catch(() => {});
      throw settleErr;
    }
  }
}
