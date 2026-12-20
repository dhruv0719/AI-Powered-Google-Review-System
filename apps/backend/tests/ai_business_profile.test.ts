import { describe, it, expect } from 'vitest';
import {
  sanitizeAiProfileText,
  resolvePreferredLanguage,
} from '../src/ai/business_profile.js';
import {
  containsRestrictedClaim,
  parseRestrictedClaimPhrases,
} from '../src/ai/restricted_claims.js';
import {
  countUnicodeCodePoints,
  normalizeAiProfileText,
  truncateUnicodeSafe,
} from '@review-system/shared';

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
}

function isWellFormedUnicode(value: string): boolean {
  const candidate = value as unknown as { isWellFormed?: () => boolean };
  return typeof candidate.isWellFormed === 'function'
    ? candidate.isWellFormed()
    : !hasLoneSurrogate(value);
}

describe('Business AI profile sanitization', () => {
  it('strips zero-width and word-joiner characters', () => {
    expect(sanitizeAiProfileText('hello\u200Bworld', 100)).toBe('helloworld');
    expect(sanitizeAiProfileText('hello\u2060world', 100)).toBe('helloworld');
  });

  it('normalizes Unicode line/paragraph separators to visible newlines', () => {
    expect(sanitizeAiProfileText('hello\u2028world', 100)).toBe('hello\nworld');
    expect(sanitizeAiProfileText('hello\u2029world', 100)).toBe('hello\nworld');
  });

  it('preserves ZWJ and ZWNJ for Indic scripts', () => {
    const withZwj = 'क्\u200Dष';
    const withZwnj = 'क्\u200Cष';
    expect(sanitizeAiProfileText(withZwj, 100)).toBe(withZwj);
    expect(sanitizeAiProfileText(withZwnj, 100)).toBe(withZwnj);
  });

  it('still strips C0/C1 controls, bidi controls, BOM, and lone surrogates', () => {
    expect(sanitizeAiProfileText('a\u0000b\u202Ec\uFEFFd', 100)).toBe('abcd');
    expect(sanitizeAiProfileText('a\uD83Db\uDC00c', 100)).toBe('abc');
    expect(normalizeAiProfileText('ok\uD83D')).toBe('ok');
    expect(hasLoneSurrogate(sanitizeAiProfileText('valid 😀 text', 100)!)).toBe(false);
  });

  it('resolves malformed stored language values to English', () => {
    expect(resolvePreferredLanguage('hi-Latn')).toBe('hi-latn');
    expect(resolvePreferredLanguage('not a language!')).toBe('en');
    expect(resolvePreferredLanguage('en\nfoo')).toBe('en');
  });

  it('preserves emoji and never splits UTF-16 surrogate pairs at the boundary', () => {
    expect(sanitizeAiProfileText('abcd😀', 5)).toBe('abcd😀');
    expect(sanitizeAiProfileText('abcde😀', 5)).toBe('abcde');

    const truncated = sanitizeAiProfileText('abcd😀tail', 5);
    expect(truncated).toBe('abcd😀');
    expect(hasLoneSurrogate(truncated!)).toBe(false);
    expect(countUnicodeCodePoints(truncated!)).toBe(5);

    const direct = truncateUnicodeSafe('abc😀def', 4);
    expect(direct).toBe('abc😀');
    expect(hasLoneSurrogate(direct)).toBe(false);
    expect(isWellFormedUnicode(direct)).toBe(true);
  });

  it('does not split emoji ZWJ grapheme clusters', () => {
    const family = '👨\u200D👩\u200D👧\u200D👦'; // 7 code points, one grapheme cluster
    expect(sanitizeAiProfileText(`ab${family}cd`, 9)).toBe(`ab${family}`);
    expect(sanitizeAiProfileText(`ab${family}cd`, 8)).toBe('ab');
    expect(hasLoneSurrogate(sanitizeAiProfileText(`ab${family}cd`, 4)!)).toBe(false);
  });

  it('preserves combining characters without orphaning them during truncation', () => {
    // NFC composes e + combining acute into a single precomposed code point.
    expect(sanitizeAiProfileText('e\u0301', 1)).toBe('é');
    expect(sanitizeAiProfileText('e\u0301', 100)).toBe('é');
    expect(sanitizeAiProfileText('नमस्ते दुनिया', 100)).toBe('नमस्ते दुनिया');

    // Truncation keeps the whole combining cluster and stops before the next character.
    expect(truncateUnicodeSafe('a\u0301b', 2)).toBe('a\u0301');
    expect(truncateUnicodeSafe('a\u0301b', 1)).toBe('');
    expect(truncateUnicodeSafe('क\u093E', 2)).toBe('का');
    expect(truncateUnicodeSafe('क\u093E', 1)).toBe('');

    // Indic conjuncts with virama are complete grapheme clusters and are never split.
    expect(truncateUnicodeSafe('नमस्ते', 5)).toBe('नम');
    expect(truncateUnicodeSafe('नमस्ते', 6)).toBe('नमस्ते');

    // Reproduces the legacy truncation case that used to leave a lone high surrogate.
    const legacyProbe = sanitizeAiProfileText('\u0958' + 'a'.repeat(497) + '😀', 499);
    expect(legacyProbe).not.toBeNull();
    expect(hasLoneSurrogate(legacyProbe!)).toBe(false);
    expect(isWellFormedUnicode(legacyProbe!)).toBe(true);
    expect(countUnicodeCodePoints(legacyProbe!)).toBeLessThanOrEqual(499);
    expect(legacyProbe!.endsWith('😀')).toBe(false);
    expect(legacyProbe!.endsWith('a')).toBe(true);
  });

  it('normalizes NFC before enforcing the code-point limit, including NFC expansion', () => {
    // U+0344 decomposes under NFC into U+0308 U+0301 (1 code point -> 2 code points).
    expect(countUnicodeCodePoints('\u0344')).toBe(1);
    expect(countUnicodeCodePoints('\u0344'.normalize('NFC'))).toBe(2);
    expect(normalizeAiProfileText('\u0344')).toBe('\u0308\u0301');
    expect(sanitizeAiProfileText('\u0344', 1)).toBeNull();
    expect(sanitizeAiProfileText('\u0344', 2)).toBe('\u0308\u0301');

    const capped = sanitizeAiProfileText('a'.repeat(8) + 'q\u0344', 10);
    expect(capped).not.toBeNull();
    expect(countUnicodeCodePoints(capped!)).toBeLessThanOrEqual(10);
    expect(hasLoneSurrogate(capped!)).toBe(false);
  });

  it('handles empty, whitespace, null/undefined, and exact max-length values', () => {
    expect(sanitizeAiProfileText(null, 80)).toBeNull();
    expect(sanitizeAiProfileText(undefined, 80)).toBeNull();
    expect(sanitizeAiProfileText('', 80)).toBeNull();
    expect(sanitizeAiProfileText('   \n\t ', 80)).toBeNull();

    const exactAscii = 'x'.repeat(80);
    expect(sanitizeAiProfileText(exactAscii, 80)).toBe(exactAscii);

    const exactEmoji = '😀'.repeat(80);
    expect(sanitizeAiProfileText(exactEmoji, 80)).toBe(exactEmoji);
    expect(countUnicodeCodePoints(sanitizeAiProfileText('😀'.repeat(81), 80)!)).toBe(80);
  });
});

describe('Restricted claim token matching', () => {
  it('parses comma, semicolon, and newline separated phrases', () => {
    const phrases = parseRestrictedClaimPhrases('free gift, lifetime warranty\nfree installation');
    expect(phrases).toEqual([
      ['free', 'gift'],
      ['lifetime', 'warranty'],
      ['free', 'installation'],
    ]);
  });

  it('matches normalized and simple plural variants', () => {
    expect(containsRestrictedClaim('A FREE-GIFT was included.', 'free gift')).toBe(true);
    expect(containsRestrictedClaim('They offered free gifts.', 'free gift')).toBe(true);
    expect(containsRestrictedClaim('Covered by lifetime warranties.', 'lifetime warranty')).toBe(
      true
    );
  });

  it('does not use naive substring matching', () => {
    expect(containsRestrictedClaim('The gift shop was free to enter.', 'free gift')).toBe(false);
    expect(containsRestrictedClaim('The warranty information was explained.', 'lifetime warranty')).toBe(
      false
    );
  });

  it('applies NFKC comparison normalization and tolerates punctuation/whitespace boundaries', () => {
    const fullWidthDraft = 'They offered ｌｉｆｅｔｉｍｅ ｗａｒｒａｎｔｙ.';
    expect(containsRestrictedClaim(fullWidthDraft, 'lifetime warranty')).toBe(true);
    // Comparison normalization must not rewrite the original draft.
    expect(fullWidthDraft).toBe('They offered ｌｉｆｅｔｉｍｅ ｗａｒｒａｎｔｙ.');

    expect(containsRestrictedClaim('They offered   lifetime\twarranty.', 'lifetime warranty')).toBe(
      true
    );
    expect(containsRestrictedClaim('LIFETIME—WARRANTY', 'lifetime warranty')).toBe(true);
    expect(containsRestrictedClaim('They offered a lifetime warranty.', 'lifetime warranty')).toBe(
      true
    );
  });

  it('documents contiguous token matching for free gift vs free gift card', () => {
    // "free gift" is a contiguous token sequence inside "free gift card", so it matches.
    expect(containsRestrictedClaim('A free gift card was included.', 'free gift')).toBe(true);
    // "gift card" alone does not contain the configured "free gift" phrase.
    expect(containsRestrictedClaim('I received a gift card as a thank-you.', 'free gift')).toBe(
      false
    );
  });

  it('catches zero-width and bidi-obfuscated claims without changing customer-facing text', () => {
    const variants = [
      'They offered a life\u200Btime warranty.',
      'They offered a life\u200Ctime warranty.',
      'They offered a life\u200Dtime warranty.',
      'They offered a life\u2060time warranty.',
      'They offered a life\uFEFFtime warranty.',
      'They offered a \u202Elifetime\u202C warranty.',
      'They offered a life\u202Atime\u202C warranty.',
    ];

    for (const draft of variants) {
      const before = draft;
      expect(containsRestrictedClaim(draft, 'lifetime warranty')).toBe(true);
      // Comparison-only normalization must not mutate the draft itself.
      expect(draft).toBe(before);
    }
  });

  it('folds scoped common Latin/Cyrillic/Greek homoglyphs for comparison only', () => {
    expect(
      containsRestrictedClaim('They offered a l\u0456fetime warranty.', 'lifetime warranty')
    ).toBe(true);
    expect(
      containsRestrictedClaim('They offered a L\u0406FETIME WARRANTY.', 'lifetime warranty')
    ).toBe(true);
    expect(
      containsRestrictedClaim('They offered a l\u03B9fetime warranty.', 'lifetime warranty')
    ).toBe(true);
    expect(containsRestrictedClaim('They offered a free g\u0456ft.', 'free gift')).toBe(true);

    // Unrelated ordinary words/other-language text must not trigger a match.
    expect(containsRestrictedClaim('Отличный сервис и приятная атмосфера.', 'free gift')).toBe(
      false
    );
  });

  it('preserves legitimate Indic ZWJ/ZWNJ during comparison', () => {
    const claim = 'क्\u200Dष सेवा';
    expect(parseRestrictedClaimPhrases(claim)).toEqual([['क्\u200Dष', 'सेवा']]);
    expect(containsRestrictedClaim('हमें क्\u200Dष सेवा मिली।', claim)).toBe(true);
    expect(containsRestrictedClaim('क्\u200Cष सेवा', claim)).toBe(false);
    expect(containsRestrictedClaim('हमें क्\u200Dष सेवा मिली।', 'free gift')).toBe(false);
  });

  it('does not detect semantic paraphrases (documented deterministic limitation)', () => {
    expect(containsRestrictedClaim('The product is covered for life.', 'lifetime warranty')).toBe(
      false
    );
    expect(
      containsRestrictedClaim('Installation was included at no cost.', 'free installation')
    ).toBe(false);
  });

  it('returns false when no claims are configured', () => {
    expect(containsRestrictedClaim('A lifetime warranty was included.', null)).toBe(false);
    expect(containsRestrictedClaim('A lifetime warranty was included.', '   ')).toBe(false);
  });
});
