import crypto from 'node:crypto';
import { canonicalizeLanguage } from './session_guard.js';

export interface FingerprintPayloadInput {
  feedback: string | null | undefined;
  rating?: number | null;
  serviceIds?: string[];
  language?: unknown;
}

interface CanonicalFingerprintFields {
  feedback: string;
  rating: number | null;
  serviceIds: string[];
}

export interface CompatiblePayloadFingerprints {
  /** Canonical fingerprint stored for newly generated drafts. */
  fingerprint: string;
  /**
   * Fingerprints accepted when validating a replay: the current fingerprint plus the
   * deterministic representations produced by previous fingerprint implementations.
   */
  acceptedFingerprints: readonly string[];
}

const FINGERPRINT_FORMAT_VERSION = 2;

function canonicalizeFingerprintFields(input: FingerprintPayloadInput): CanonicalFingerprintFields {
  // 1. Canonicalize feedback: Unicode NFC normalization and trimming
  const feedback = (input.feedback ?? '').normalize('NFC').trim();

  // 2. Canonicalize rating: integer 1-5 or null
  const rating =
    typeof input.rating === 'number' &&
    Number.isInteger(input.rating) &&
    input.rating >= 1 &&
    input.rating <= 5
      ? input.rating
      : null;

  // 3. Canonicalize service IDs: deduplicate and sort alphabetically
  const serviceIds = Array.from(
    new Set((input.serviceIds ?? []).map((id) => id.trim().toLowerCase()))
  ).sort();

  return { feedback, rating, serviceIds };
}

function hashCanonicalPayload(payload: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload), 'utf8')
    .digest('hex');
}

/**
 * Computes the deterministic fingerprints relevant to idempotency replay validation.
 *
 * New drafts store `fingerprint`, which uses a versioned canonical envelope and preserves
 * the distinction between an omitted language (`null`) and an explicitly requested language
 * (including `en`).
 *
 * Replay validation also accepts two deterministic legacy representations for the exact same
 * payload fields (feedback, rating, serviceIds, and language):
 * - Unversioned current envelope: omitted language serialized as `null`.
 * - Pre-language-distinction envelope: omitted language defaulted to `'en'`.
 *
 * Only hashes derived from the identical request payload are included; arbitrary fingerprint
 * mismatches are never accepted.
 */
export function computeCompatiblePayloadFingerprints(
  input: FingerprintPayloadInput
): CompatiblePayloadFingerprints {
  const fields = canonicalizeFingerprintFields(input);
  const validatedLanguage = canonicalizeLanguage(input.language);
  const canonicalLanguage = input.language === undefined ? null : validatedLanguage;

  const fingerprint = hashCanonicalPayload({
    fingerprintVersion: FINGERPRINT_FORMAT_VERSION,
    canonicalLanguage,
    feedback: fields.feedback,
    rating: fields.rating,
    serviceIds: fields.serviceIds,
  });

  // Previous unversioned implementation (omitted language encoded as null).
  const unversionedFingerprint = hashCanonicalPayload({
    canonicalLanguage,
    feedback: fields.feedback,
    rating: fields.rating,
    serviceIds: fields.serviceIds,
  });

  // Legacy implementation (omitted language defaulted to 'en').
  const legacyFingerprint = hashCanonicalPayload({
    canonicalLanguage: validatedLanguage,
    feedback: fields.feedback,
    rating: fields.rating,
    serviceIds: fields.serviceIds,
  });

  return {
    fingerprint,
    acceptedFingerprints: Array.from(
      new Set([fingerprint, unversionedFingerprint, legacyFingerprint])
    ),
  };
}

/**
 * Computes the canonical deterministic SHA-256 payload fingerprint stored for new drafts.
 *
 * Uses deterministic canonical serialization and cryptographic hashing,
 * with structural ambiguity eliminated by canonical serialization.
 *
 * Keys in canonical structure:
 * - fingerprintVersion: fingerprint envelope version
 * - canonicalLanguage: lowercase canonical language code, or null when the request omitted it
 * - feedback: NFC normalized and trimmed customer feedback text
 * - rating: integer 1-5 or null
 * - serviceIds: deduplicated, lowercase, lexicographically sorted UUID strings
 */
export function computePayloadFingerprint(input: FingerprintPayloadInput): string {
  return computeCompatiblePayloadFingerprints(input).fingerprint;
}
