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
  feedback: string | undefined;
  /** Canonicalized explicit request language, or undefined when omitted. */
  requestedLanguage?: string;
  /** Stored tenant preference used when the request language is omitted. */
  tenantPreferredLanguage: string;
  targetContext?: TargetBusinessContext;
}

export interface PreparedFeedback {
  effectiveLanguage: string;
  acceptedExperience: string;
  sanitizedExperience: string;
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
 * Pipeline (order preserved from normal generation):
 * 1. Raw substantive-content check
 * 2. Deterministic instruction sanitization
 * 3. Third-party allegation guard
 * 4. Language-aware meaningful-input validation
 * 5. PII redaction
 * 6. Post-redaction substantive-content check
 */
export function prepareFeedbackForGeneration(
  input: FeedbackPreparationInput
): FeedbackPreparationResult {
  const rawFeedback = (input.feedback ?? '').trim();
  if (rawFeedback.length === 0 || !hasSubstantiveFeedbackContent(rawFeedback)) {
    return {
      outcome: 'insufficient_context',
      reasonCode: 'NON_SUBSTANTIVE_INPUT',
    };
  }

  const effectiveLanguage = resolveEffectiveFeedbackLanguage(
    input.requestedLanguage,
    input.tenantPreferredLanguage
  );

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
      acceptedExperience,
      sanitizedExperience,
    },
  };
}
