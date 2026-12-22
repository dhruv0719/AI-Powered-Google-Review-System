import { AiAssistantConstants } from '@review-system/shared';

export { AiAssistantConstants };

/**
 * Maximum permitted grapheme count for a generated review draft.
 * Allows up to 20% natural grammar/spelling expansion over MAX_FEEDBACK_LENGTH (500).
 */
export const MAX_DRAFT_LENGTH = 600;

/**
 * Defensive character ceiling for provider prompt payloads.
 * Sized to fit the platform safety instructions plus the maximum bounded tenant AI
 * profile context (category, description, custom guidance, restricted claims, services).
 * Token budgeting, completion limits, quotas, and rate limits are enforced separately.
 */
export const MAX_PROMPT_CHAR_LENGTH = 16_000;

export interface ValidationSuccess {
  isValid: true;
  graphemeCount: number;
  wordCount: number;
}

export interface ValidationFailure {
  isValid: false;
  reasonCode:
    | 'INPUT_TOO_SHORT'
    | 'INPUT_TOO_LONG'
    | 'NON_SUBSTANTIVE_INPUT'
    | 'INSUFFICIENT_WORDS'
    | 'REPEATED_GRAPHEME_FLOOD'
    | 'LOW_CHARACTER_DIVERSITY'
    | 'LATIN_KEYBOARD_MASH';
  message: string;
}

export type InputValidationResult = ValidationSuccess | ValidationFailure;

export interface OutputValidationSuccess {
  isValid: true;
  graphemeCount: number;
  draft: string;
}

export interface OutputValidationFailure {
  isValid: false;
  reasonCode:
    | 'MALFORMED_PROVIDER_OUTPUT'
    | 'OUTPUT_TOO_SHORT'
    | 'OUTPUT_TOO_LONG'
    | 'UNGROUNDED_NUMERIC_ENTITY'
    | 'UNSUPPORTED_CLAIM_DETECTED'
    | 'MISSING_SELECTED_SERVICE'
    | 'SENTIMENT_INVERSION_DETECTED'
    | 'META_TEXT_DETECTED'
    | 'PROHIBITED_URL_DETECTED'
    | 'PROHIBITED_PLACEHOLDER_LEAK'
    | 'INSTRUCTION_LEAKAGE_DETECTED'
    | 'RESTRICTED_CLAIM_DETECTED';
  message: string;
}

export type OutputValidationResult = OutputValidationSuccess | OutputValidationFailure;

export interface AiPromptMessage {
  role: 'system' | 'user';
  content: string;
}

export interface AiGenerationOptions {
  promptMessages: AiPromptMessage[];
  language?: string;
  temperature?: number;
  signal?: AbortSignal;
}

export interface AiGenerationResult {
  status: 'generated' | 'insufficient_context';
  draft: string | null;
  model: string;
  tokenUsage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

// --- Typed Errors ---

export interface AiErrorMetadata {
  providerName?: string;
  reasonCode?: string;
}

function readSafeAiErrorMetadata(metadata: unknown): AiErrorMetadata {
  if (!metadata || typeof metadata !== 'object') return {};
  const record = metadata as Record<string, unknown>;
  const result: AiErrorMetadata = {};
  if (typeof record.providerName === 'string' && record.providerName.trim().length > 0) {
    result.providerName = record.providerName.trim();
  }
  if (typeof record.reasonCode === 'string' && record.reasonCode.trim().length > 0) {
    result.reasonCode = record.reasonCode.trim();
  }
  return result;
}

export class AiProviderTimeoutError extends Error {
  public readonly code = 'AI_PROVIDER_TIMEOUT';
  public readonly providerName?: string;
  public readonly reasonCode: string;

  constructor(message = 'AI provider request timed out', metadata?: AiErrorMetadata) {
    super(message);
    this.name = 'AiProviderTimeoutError';
    const safeMeta = readSafeAiErrorMetadata(metadata);
    this.providerName = safeMeta.providerName;
    this.reasonCode = safeMeta.reasonCode ?? 'PROVIDER_TIMEOUT';
  }
}

export class AiProviderUnavailableError extends Error {
  public readonly code = 'AI_PROVIDER_UNAVAILABLE';
  public readonly providerName?: string;
  public readonly reasonCode: string;

  constructor(
    message = 'AI provider is unavailable or rate limited',
    public readonly retryAfterSeconds?: number,
    metadata?: AiErrorMetadata
  ) {
    super(message);
    this.name = 'AiProviderUnavailableError';
    const safeMeta = readSafeAiErrorMetadata(metadata);
    this.providerName = safeMeta.providerName;
    this.reasonCode = safeMeta.reasonCode ?? 'PROVIDER_UNAVAILABLE';
  }
}

/**
 * Malformed provider output error. Raw provider output is intentionally never stored on the
 * error object (not even as an enumerable/non-enumerable field) so it cannot serialize into
 * logs. Only safe metadata (provider name/reason code) is retained.
 */
export class AiMalformedResponseError extends Error {
  public readonly code = 'MALFORMED_PROVIDER_OUTPUT';
  public readonly providerName?: string;
  public readonly reasonCode: string;

  constructor(message: string, metadata?: unknown) {
    super(message);
    this.name = 'AiMalformedResponseError';
    const safeMeta = readSafeAiErrorMetadata(metadata);
    this.providerName = safeMeta.providerName;
    this.reasonCode = safeMeta.reasonCode ?? 'MALFORMED_RESPONSE';
  }
}

/**
 * Thrown when a provider's defensive prompt ceiling is exceeded before any network call.
 * The orchestrator normally prevents this earlier; retaining a distinct type lets the
 * pre-provider path refund global budget instead of charging a provider attempt.
 */
export class AiPromptTooLargeError extends AiMalformedResponseError {
  constructor(
    message = `Total prompt character length exceeds the maximum safety ceiling`,
    metadata?: AiErrorMetadata
  ) {
    super(message, { ...metadata, reasonCode: metadata?.reasonCode ?? 'PROMPT_TOO_LARGE' });
    this.name = 'AiPromptTooLargeError';
  }
}
