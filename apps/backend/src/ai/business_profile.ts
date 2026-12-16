import {
  BrandVoice,
  BrandVoiceGuidance,
  DEFAULT_BRAND_VOICE,
  DEFAULT_PREFERRED_LANGUAGE,
  LANGUAGE_TAG_REGEX,
} from '@review-system/shared';

// Removes C0/C1 control characters while preserving tabs and newlines.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Unicode line/paragraph separators are rendered as invisible line breaks by some systems.
const LINE_SEPARATOR_CHARS = /[\u2028\u2029]/g;
// Removes invisible formatting characters, bidirectional overrides/isolates, and BOM.
// ZWJ/ZWNJ (U+200C/U+200D) are preserved because Indic scripts legitimately use them.
const INVISIBLE_FORMAT_CHARS = /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;

/**
 * Normalizes operator-provided business AI profile text before persistence or prompt use.
 * This text is business metadata, never system instructions. It is stored/transmitted as
 * untrusted contextual data and must always remain subordinate to platform safety rules.
 */
export function sanitizeAiProfileText(
  value: string | null | undefined,
  maxLength: number
): string | null {
  if (value === null || value === undefined) return null;

  const normalized = value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(LINE_SEPARATOR_CHARS, '\n')
    .replace(CONTROL_CHARS, '')
    .replace(INVISIBLE_FORMAT_CHARS, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (normalized.length === 0) return null;
  return normalized.slice(0, maxLength);
}

/** Resolves a stored/requested brand voice to a supported key, defaulting safely. */
export function resolveBrandVoice(value: string | null | undefined): BrandVoice {
  if (value && Object.prototype.hasOwnProperty.call(BrandVoiceGuidance, value)) {
    return value as BrandVoice;
  }
  return DEFAULT_BRAND_VOICE;
}

/** Resolves a stored/requested language code, defaulting safely to English. */
export function resolvePreferredLanguage(value: string | null | undefined): string {
  const normalized = (value ?? '').trim().toLowerCase();
  return LANGUAGE_TAG_REGEX.test(normalized) ? normalized : DEFAULT_PREFERRED_LANGUAGE;
}
