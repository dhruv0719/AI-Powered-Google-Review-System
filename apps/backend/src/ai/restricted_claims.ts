/**
 * Deterministic restricted-claim detection for generated drafts.
 *
 * Operators configure a free-text list (comma, semicolon, or newline separated). Matching is
 * token-based rather than substring-based, so "free gift" does not match "free gift card"
 * merely because the characters occur, and punctuation/hyphenation/case do not evade the
 * check. This catches configured phrases and simple plural variants; it does not attempt
 * semantic paraphrase or synonym detection.
 */

const TOKEN_REGEX = /[\p{L}\p{N}]+/gu;

function normalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase();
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
