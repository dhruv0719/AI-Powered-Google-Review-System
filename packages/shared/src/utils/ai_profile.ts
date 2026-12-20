/**
 * Unicode-safe normalization and length handling for tenant AI profile text.
 *
 * Length limits are enforced in Unicode code points (not UTF-16 code units or grapheme
 * clusters). PostgreSQL `VARCHAR(n)` limits are defined in characters/code points, so this
 * metric keeps validated values safe for persistence while allowing emoji and other
 * supplementary-plane characters to count as a single character. Truncation is additionally
 * grapheme-cluster safe, so it never splits surrogate pairs, emoji ZWJ sequences, or Indic
 * combining sequences at a boundary.
 */

// Removes C0/C1 control characters while preserving tabs and newlines.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Unicode line/paragraph separators are rendered as invisible line breaks by some systems.
const LINE_SEPARATOR_CHARS = /[\u2028\u2029]/g;
// Removes invisible formatting characters, bidirectional overrides/isolates, and BOM.
// ZWJ/ZWNJ (U+200C/U+200D) are preserved because Indic scripts legitimately use them.
const INVISIBLE_FORMAT_CHARS = /[\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
// Unpaired UTF-16 surrogate code units are not valid Unicode scalar values and cannot be
// persisted safely in UTF-8 PostgreSQL columns. Valid surrogate pairs are preserved.
const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Counts Unicode code points, matching PostgreSQL VARCHAR character-length semantics. */
export function countUnicodeCodePoints(value: string): number {
  return Array.from(value).length;
}

/**
 * Normalizes operator-provided business AI profile text without truncating it.
 * This text is business metadata, never system instructions. It is stored/transmitted as
 * untrusted contextual data and must always remain subordinate to platform safety rules.
 */
export function normalizeAiProfileText(value: string): string {
  return value
    .replace(LONE_SURROGATES, '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(LINE_SEPARATOR_CHARS, '\n')
    .replace(CONTROL_CHARS, '')
    .replace(INVISIBLE_FORMAT_CHARS, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Truncates to at most `maxCodePoints` Unicode code points without splitting a grapheme
 * cluster. If the first grapheme cluster itself exceeds the limit, an empty string is
 * returned.
 */
export function truncateUnicodeSafe(value: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return '';
  if (countUnicodeCodePoints(value) <= maxCodePoints) return value;

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let result = '';
  let usedCodePoints = 0;

  for (const { segment } of segmenter.segment(value)) {
    const segmentCodePoints = countUnicodeCodePoints(segment);
    if (usedCodePoints + segmentCodePoints > maxCodePoints) break;
    result += segment;
    usedCodePoints += segmentCodePoints;
  }

  return result;
}

/**
 * Normalizes operator-provided profile text and safely limits it to `maxLength` Unicode
 * code points. Normalization happens before truncation so NFC composition/expansion is
 * accounted for first. Empty or fully stripped values become `null`.
 */
export function sanitizeAiProfileText(
  value: string | null | undefined,
  maxLength: number
): string | null {
  if (value === null || value === undefined) return null;

  const normalized = normalizeAiProfileText(value);
  if (normalized.length === 0) return null;

  const truncated = truncateUnicodeSafe(normalized, maxLength);
  return truncated.length === 0 ? null : truncated;
}
