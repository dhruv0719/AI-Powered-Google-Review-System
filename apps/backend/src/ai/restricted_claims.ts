/**
 * Deterministic restricted-claim detection for generated drafts.
 *
 * Operators configure a free-text list (comma, semicolon, or newline separated). Matching is
 * token-based rather than naive substring matching, so individual words in an unrelated
 * context are allowed, while punctuation, hyphenation, case, ordinary plural variants,
 * invisible formatting characters, and common Latin/Cyrillic/Greek homoglyph substitutions
 * do not evade the check. Because matching is contiguous token-sequence matching, a
 * configured phrase such as "free gift" also matches "free gift card" (the phrase tokens
 * appear consecutively); it does not match an unrelated "gift card" or "free to enter gift
 * shop".
 *
 * Comparison-only normalization: the draft/customer-facing text is never modified here.
 * Unicode NFKC normalization, lowercasing, formatting-character removal, and scoped
 * homoglyph folding operate only on temporary tokens used for comparison. Zero-width
 * joiner/non-joiner (ZWJ/ZWNJ) are preserved when they occur between characters of Indic
 * scripts so legitimate Indic conjuncts remain intact, while they are removed inside other
 * scripts (e.g. to catch "life\u200Dtime"). Formatting characters such as ZWSP, word joiners,
 * bidi controls, and BOM are removed for comparison.
 *
 * Limitation: this deterministic matcher catches configured phrases and surface variants;
 * it does not detect semantic paraphrases, synonyms, or implied claims that avoid the
 * configured words (e.g. "covered for life" for "lifetime warranty", or "no-cost fitting"
 * for "free installation"). The system prompt separately instructs the model not to state,
 * imply, or hint at restricted claims.
 */

const TOKEN_REGEX = /[\p{L}\p{N}\p{M}]+(?:[\u200C\u200D][\p{L}\p{N}\p{M}]+)*/gu;
const FORMAT_CHAR_REGEX = /\p{Cf}/u;
// Core Indic script blocks. Used only to decide whether a ZWJ/ZWNJ is legitimate content.
const INDIC_CHAR_REGEX = /[\u0900-\u0DFF\u1CD0-\u1CFF]/u;

/**
 * Deliberately scoped visually-confusable character folding for comparison only. This is
 * not broad transliteration: only common Latin/Cyrillic/Greek homoglyphs that are commonly
 * used to disguise Latin-script restricted phrases are mapped, and token-sequence matching
 * still requires the complete configured phrase.
 */
const CONFUSABLE_FOLD_MAP: Record<string, string> = {
  // Cyrillic uppercase
  '\u0410': 'A', // А
  '\u0412': 'B', // В
  '\u0415': 'E', // Е
  '\u041A': 'K', // К
  '\u041C': 'M', // М
  '\u041D': 'H', // Н
  '\u041E': 'O', // О
  '\u0420': 'P', // Р
  '\u0421': 'C', // С
  '\u0422': 'T', // Т
  '\u0423': 'Y', // У
  '\u0425': 'X', // Х
  '\u0406': 'I', // І
  '\u0408': 'J', // Ј
  '\u0405': 'S', // Ѕ
  // Cyrillic lowercase
  '\u0430': 'a', // а
  '\u0435': 'e', // е
  '\u043E': 'o', // о
  '\u0440': 'p', // р
  '\u0441': 'c', // с
  '\u0443': 'y', // у
  '\u0445': 'x', // х
  '\u0456': 'i', // і
  '\u0458': 'j', // ј
  '\u0455': 's', // ѕ
  '\u0501': 'd', // ԁ
  '\u04CF': 'l', // ӏ
  // Greek uppercase
  '\u0391': 'A', // Α
  '\u0392': 'B', // Β
  '\u0395': 'E', // Ε
  '\u0396': 'Z', // Ζ
  '\u0397': 'H', // Η
  '\u0399': 'I', // Ι
  '\u039A': 'K', // Κ
  '\u039C': 'M', // Μ
  '\u039D': 'N', // Ν
  '\u039F': 'O', // Ο
  '\u03A1': 'P', // Ρ
  '\u03A4': 'T', // Τ
  '\u03A5': 'Y', // Υ
  '\u03A7': 'X', // Χ
  // Greek lowercase
  '\u03B1': 'a', // α
  '\u03B5': 'e', // ε
  '\u03B9': 'i', // ι
  '\u03BA': 'k', // κ
  '\u03BD': 'v', // ν
  '\u03BF': 'o', // ο
  '\u03C1': 'p', // ρ
  '\u03C4': 't', // τ
  '\u03C5': 'u', // υ
  '\u03C7': 'x', // χ
};

const CONFUSABLE_FOLD_REGEX = new RegExp(
  `[${Object.keys(CONFUSABLE_FOLD_MAP).join('')}]`,
  'gu'
);

/** Removes Unicode formatting chars for comparison while preserving Indic ZWJ/ZWNJ. */
function stripFormattingForComparison(value: string): string {
  const chars = Array.from(value);
  let result = '';

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;

    if (ch === '\u200C' || ch === '\u200D') {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if (prev && next && INDIC_CHAR_REGEX.test(prev) && INDIC_CHAR_REGEX.test(next)) {
        result += ch;
      }
      continue;
    }

    if (FORMAT_CHAR_REGEX.test(ch)) {
      continue;
    }

    result += ch;
  }

  return result;
}

function foldConfusables(value: string): string {
  return value.replace(CONFUSABLE_FOLD_REGEX, (ch) => CONFUSABLE_FOLD_MAP[ch] ?? ch);
}

function normalizeText(value: string): string {
  const formatted = stripFormattingForComparison(value.normalize('NFKC'));
  return foldConfusables(formatted).toLowerCase();
}

function tokenize(value: string): string[] {
  return normalizeText(value).match(TOKEN_REGEX) ?? [];
}

/**
 * Lightweight English plural normalization used only for matching. It is intentionally
 * conservative: common singular/plural forms match, while words ending in ss/us/is are left
 * alone to avoid mangling "business", "status", or "this".
 */
function canonicalToken(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.length > 4 && token.endsWith('es') && /(?:ch|sh|x|z|ss)$/.test(token.slice(0, -2))) {
    return token.slice(0, -2);
  }
  if (token.length > 4 && token.endsWith('s') && !/(?:ss|us|is)$/.test(token)) {
    return token.slice(0, -1);
  }
  return token;
}

function containsTokenSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || haystack.length < needle.length) return false;
  const canonicalNeedle = needle.map(canonicalToken);

  for (let start = 0; start <= haystack.length - needle.length; start++) {
    let matches = true;
    for (let offset = 0; offset < needle.length; offset++) {
      if (canonicalToken(haystack[start + offset]!) !== canonicalNeedle[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }

  return false;
}

/** Splits the operator-configured list into tokenized claim phrases. */
export function parseRestrictedClaimPhrases(
  restrictedClaims: string | null | undefined
): string[][] {
  if (!restrictedClaims) return [];

  const seen = new Set<string>();
  const phrases: string[][] = [];

  for (const rawPhrase of restrictedClaims.split(/\r?\n|[,;]+/)) {
    const tokens = tokenize(rawPhrase);
    if (tokens.length === 0) continue;
    const key = tokens.map(canonicalToken).join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    phrases.push(tokens);
  }

  return phrases;
}

/**
 * Returns true when the draft contains any configured restricted-claim phrase.
 *
 * Policy: a configured restriction is authoritative for AI-generated output. The check is
 * applied to the generated draft regardless of whether the same phrase appeared in customer
 * feedback; this avoids the AI laundering a prohibited claim through a customer-written
 * sentence while still allowing the customer to write their own review directly.
 */
export function containsRestrictedClaim(
  draft: string,
  restrictedClaims: string | null | undefined
): boolean {
  const draftTokens = tokenize(draft);
  if (draftTokens.length === 0) return false;

  return parseRestrictedClaimPhrases(restrictedClaims).some((phrase) =>
    containsTokenSequence(draftTokens, phrase)
  );
}
