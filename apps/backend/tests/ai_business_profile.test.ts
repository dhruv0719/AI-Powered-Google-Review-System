import { describe, it, expect } from 'vitest';
import {
  sanitizeAiProfileText,
  resolvePreferredLanguage,
} from '../src/ai/business_profile.js';
import {
  containsRestrictedClaim,
  parseRestrictedClaimPhrases,
} from '../src/ai/restricted_claims.js';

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

  it('still strips C0/C1 controls, bidi controls, and BOM', () => {
    expect(sanitizeAiProfileText('a\u0000b\u202Ec\uFEFFd', 100)).toBe('abcd');
  });

  it('resolves malformed stored language values to English', () => {
    expect(resolvePreferredLanguage('hi-Latn')).toBe('hi-latn');
    expect(resolvePreferredLanguage('not a language!')).toBe('en');
    expect(resolvePreferredLanguage('en\nfoo')).toBe('en');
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

  it('returns false when no claims are configured', () => {
    expect(containsRestrictedClaim('A lifetime warranty was included.', null)).toBe(false);
    expect(containsRestrictedClaim('A lifetime warranty was included.', '   ')).toBe(false);
  });
});
