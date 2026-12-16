import { z } from 'zod';
import { BusinessAiProfileLimits, LANGUAGE_TAG_REGEX } from '../constants/index.js';

/**
 * Shared language-tag validation used by both tenant profile settings and the public
 * draft request. Kept conservative to match the existing database column/check constraint:
 * primary subtag (2-3 letters) plus at most one 2-8 character subtag.
 */
export const LanguageTagSchema = z
  .string()
  .trim()
  .min(2, { message: 'Language code must be at least 2 characters' })
  .max(BusinessAiProfileLimits.PREFERRED_LANGUAGE, {
    message: `Language code cannot exceed ${BusinessAiProfileLimits.PREFERRED_LANGUAGE} characters`,
  })
  .regex(LANGUAGE_TAG_REGEX, {
    message:
      'Language code must be a valid code such as en, hi, gu, en-US, or hi-Latn',
  })
  .transform((value) => value.toLowerCase());

export type LanguageTag = z.infer<typeof LanguageTagSchema>;
