import { resolvePreferredLanguage } from './business_profile.js';
import { MeaningfulInputValidator } from './input_validator.js';
import { DeterministicInstructionSanitizer } from './instruction_sanitizer.js';
import { PiiRedactor } from './pii_redactor.js';
import { hasSubstantiveFeedbackContent } from './substantive_feedback.js';
import {
  ThirdPartyAllegationGuard,
  TargetBusinessContext,
} from './third_party_allegation_guard.js';

export interface FeedbackPreparationInput {
  /** Null, undefined, empty, or whitespace-only means no written feedback was supplied. */
  feedback: string | null | undefined;
  /** Canonicalized explicit request language, or undefined when omitted. */
  requestedLanguage?: string;
  /** Stored tenant preference used when the request language is omitted. */
  tenantPreferredLanguage: string;
  targetContext?: TargetBusinessContext;
}

export interface PreparedFeedback {
  effectiveLanguage: string;
  /**
   * Null when the customer supplied no written feedback. Callers must treat this
   * as an explicit no-feedback state rather than inserting placeholder text.
   */
  writtenFeedback: {
    acceptedExperience: string;
    sanitizedExperience: string;
  } | null;
}

export type FeedbackPreparationResult =
  | { outcome: 'ready'; feedback: PreparedFeedback }
  | { outcome: 'insufficient_context'; reasonCode: string }
  | { outcome: 'validation_error'; reasonCode: 'INPUT_TOO_LONG'; message: string };

/**
 * Resolves the effective draft language shared by replay validation and normal
 * generation: explicit request language, else tenant preference fallback.
 */
export function resolveEffectiveFeedbackLanguage(
  requestedLanguage: string | undefined,
  tenantPreferredLanguage: string
): string {
  return requestedLanguage ?? resolvePreferredLanguage(tenantPreferredLanguage);
}

/**
 * Shared in-memory feedback preparation pipeline used by both idempotency replay
 * eligibility and normal draft generation.
 *
 * Pipeline:
 * 0. Null/omitted/empty/whitespace-only feedback returns an explicit ready
 *    no-written-feedback state.
 * 1. Raw substantive-content check for non-empty feedback
 * 2. Deterministic instruction sanitization
 * 3. Third-party allegation guard
 * 4. Language-aware meaningful-input validation
 * 5. PII redaction
 * 6. Post-redaction substantive-content check
 */
export function prepareFeedbackForGeneration(
  input: FeedbackPreparationInput
): FeedbackPreparationResult {
  const effectiveLanguage = resolveEffectiveFeedbackLanguage(
    input.requestedLanguage,
    input.tenantPreferredLanguage
  );

  const rawFeedback = (input.feedback ?? '').trim();
  if (rawFeedback.length === 0) {
    // Written feedback is optional. Preserve an explicit no-feedback state so
    // callers can generate from rating, services, and verified business context
    // without injecting placeholder feedback text.
    return {
      outcome: 'ready',
      feedback: {
        effectiveLanguage,
        writtenFeedback: null,
      },
    };
  }

  if (!hasSubstantiveFeedbackContent(rawFeedback)) {
    return {
      outcome: 'insufficient_context',
      reasonCode: 'NON_SUBSTANTIVE_INPUT',
    };
  }

  const sanitizationResult = DeterministicInstructionSanitizer.sanitize(
    rawFeedback,
    effectiveLanguage
  );
  const acceptedExperience = sanitizationResult.acceptedExperienceText;
  if (
    sanitizationResult.category === 'INSUFFICIENT_CONTEXT' ||
    sanitizationResult.category === 'AMBIGUOUS' ||
    !acceptedExperience ||
    acceptedExperience.trim().length === 0 ||
    !hasSubstantiveFeedbackContent(acceptedExperience)
  ) {
    return {
      outcome: 'insufficient_context',
      reasonCode: sanitizationResult.reasonCode ?? 'INSUFFICIENT_CONTEXT',
    };
  }

  const allegationCheck = ThirdPartyAllegationGuard.check(
    acceptedExperience,
    input.targetContext
  );
  if (allegationCheck.isAllegationDetected) {
    return {
      outcome: 'insufficient_context',
      reasonCode: allegationCheck.reasonCode ?? 'THIRD_PARTY_ALLEGATION_DETECTED',
    };
  }

  const validationResult = MeaningfulInputValidator.validate(
    acceptedExperience,
    effectiveLanguage
  );
  if (!validationResult.isValid) {
    if (validationResult.reasonCode === 'INPUT_TOO_LONG') {
      return {
        outcome: 'validation_error',
        reasonCode: 'INPUT_TOO_LONG',
        message: validationResult.message,
      };
    }
    return {
      outcome: 'insufficient_context',
      reasonCode: validationResult.reasonCode,
    };
  }

  const sanitizedExperience = PiiRedactor.redact(acceptedExperience).sanitizedText.trim();
  if (
    sanitizedExperience.length === 0 ||
    !hasSubstantiveFeedbackContent(sanitizedExperience)
  ) {
    return {
      outcome: 'insufficient_context',
      reasonCode: 'NON_SUBSTANTIVE_INPUT',
    };
  }

  return {
    outcome: 'ready',
    feedback: {
      effectiveLanguage,
      writtenFeedback: {
        acceptedExperience,
        sanitizedExperience,
      },
    },
  };
}
