import { PII_REDACTION_PLACEHOLDER_REGEX } from './pii_redactor.js';

/**
 * Unicode format controls and other invisible formatting characters, including
 * zero-width space (U+200B), bidi controls, word joiner, BOM, and soft hyphen.
 *
 * These characters are stripped only from the copy used for substantive-content
 * checks. Legitimate combining marks (Mn/Mc/Me) are preserved so Indic and other
 * Unicode text remain intact.
 */
const INVISIBLE_FORMAT_CHARS_REGEX = /\p{Cf}/gu;

const SUBSTANTIVE_CHAR_REGEX = /[\p{L}\p{N}]/u;

/**
 * Returns a normalized copy of feedback with invisible formatting characters and
 * PII-redaction placeholder tokens removed. Used only for validation decisions;
 * callers still send/transform the original text through their normal paths.
 */
export function normalizeForSubstantiveCheck(text: string): string {
  return text
    .normalize('NFC')
    .replace(INVISIBLE_FORMAT_CHARS_REGEX, '')
    .replace(PII_REDACTION_PLACEHOLDER_REGEX, '');
}

/**
 * AC-AI-003 substantive feedback check.
 *
 * Feedback is substantive only when it contains at least one genuine Unicode
 * letter or number after ignoring Unicode formatting/invisible characters and
 * PII-redaction placeholder tokens. This rejects invisible-only, punctuation-only,
 * symbol/emoji-only, and PII-placeholder-only inputs without imposing an arbitrary
 * minimum character or grapheme count, and preserves short multilingual feedback
 * such as "Great!", "Good food", "સરસ!", and "बढ़िया!".
 */
export function hasSubstantiveFeedbackContent(text: string): boolean {
  if (typeof text !== 'string') return false;
  const candidate = normalizeForSubstantiveCheck(text);
  return SUBSTANTIVE_CHAR_REGEX.test(candidate);
}
