/**
 * Structured, sanitized error fields for logs.
 *
 * Raw Error objects and raw provider/database payloads must never be serialized into logs.
 * This helper extracts only bounded, allowlisted-shape metadata (error name/code, provider
 * name, safe reason code, status/retry metadata) and deliberately excludes messages, stacks,
 * causes, and arbitrary enumerable properties such as `rawPayload`.
 */

export interface SafeErrorLogFields {
  errorName: string;
  errorCode: string;
  providerName?: string;
  reasonCode?: string;
  statusCode?: number;
  retryAfterSeconds?: number;
}

export interface SafeErrorOptions {
  fallbackErrorCode?: string;
  fallbackReasonCode?: string;
  providerName?: string;
}

const SAFE_TOKEN_REGEX = /^[A-Za-z0-9_.:-]{1,80}$/;

function safeToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_TOKEN_REGEX.test(trimmed) ? trimmed : undefined;
}

function safeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function safeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value;
}

function safeGet(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

export function toSafeErrorFields(error: unknown, options?: SafeErrorOptions): SafeErrorLogFields {
  const fallbackErrorCode = safeToken(options?.fallbackErrorCode);
  const fallbackReasonCode = safeToken(options?.fallbackReasonCode);
  const fallbackProviderName = safeToken(options?.providerName);

  let record: Record<string, unknown> | undefined;
  try {
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
      record = error as Record<string, unknown>;
    }
  } catch {
    record = undefined;
  }

  const errorName =
    safeToken(record ? safeGet(record, 'errorName') : undefined) ??
    safeToken(record ? safeGet(record, 'name') : undefined) ??
    safeToken(record ? safeGet(record, 'type') : undefined) ??
    'NonError';

  const errorCode =
    safeToken(record ? safeGet(record, 'errorCode') : undefined) ??
    safeToken(record ? safeGet(record, 'code') : undefined) ??
    fallbackErrorCode ??
    'UNKNOWN_ERROR';

  const providerName =
    safeToken(record ? safeGet(record, 'providerName') : undefined) ?? fallbackProviderName;

  const reasonCode =
    safeToken(record ? safeGet(record, 'reasonCode') : undefined) ?? fallbackReasonCode;

  const statusCode = safeInteger(
    record ? safeGet(record, 'statusCode') ?? safeGet(record, 'status') : undefined
  );
  const retryAfterSeconds = safeNumber(
    record ? safeGet(record, 'retryAfterSeconds') ?? safeGet(record, 'retryAfter') : undefined
  );

  const safe: SafeErrorLogFields = {
    errorName,
    errorCode,
  };
  if (providerName) safe.providerName = providerName;
  if (reasonCode) safe.reasonCode = reasonCode;
  if (statusCode !== undefined) safe.statusCode = statusCode;
  if (retryAfterSeconds !== undefined) safe.retryAfterSeconds = retryAfterSeconds;
  return safe;
}

/**
 * Pino serializer for any `err`/`error` field. Returns only allowlisted structured metadata
 * and never the raw error message, stack, cause, or enumerable payload.
 */
export function safeErrorSerializer(value: unknown): SafeErrorLogFields {
  return toSafeErrorFields(value);
}
