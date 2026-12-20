import {
  BrandVoice,
  BrandVoiceGuidance,
  DEFAULT_BRAND_VOICE,
  DEFAULT_PREFERRED_LANGUAGE,
  LANGUAGE_TAG_REGEX,
  sanitizeAiProfileText,
} from '@review-system/shared';

// Re-exported from shared so API validation and route/prompt sanitization use one contract.
export { sanitizeAiProfileText };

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
