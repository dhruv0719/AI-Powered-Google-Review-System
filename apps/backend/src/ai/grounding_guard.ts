/**
 * Deterministic grounding checks for generated review drafts.
 *
 * Prompt instructions alone cannot guarantee that a provider will avoid inventing
 * experiences that the customer never reported. This guard rejects specific
 * factual claim categories unless the customer's written feedback contains
 * matching evidence. When no written feedback was supplied, evidence is empty,
 * so any unreported claim category is rejected while rating-derived sentiment and
 * selected-service references remain allowed.
 *
 * The lexicon is intentionally category-neutral (no dental-specific rules) so it
 * applies consistently across all tenant business types.
 */

export interface OutputGroundingContext {
  /** False when the customer supplied only a rating and selected services. */
  hasWrittenFeedback: boolean;
  services?: string[];
  businessName?: string | null;
  locationName?: string | null;
}

export interface UnsupportedClaim {
  category: string;
  term: string;
}

interface ClaimCategory {
  id: string;
  /** Terms in the draft that assert a specific unreported fact/experience. */
  terms: string[];
  /** Terms in the customer's written feedback that ground the claim. */
  evidenceTerms: string[];
  /**
   * Optional additional evidence requirement. When present, the source must
   * contain at least one evidence term AND at least one required term.
   */
  requiredEvidenceTerms?: string[];
}

const STAFF_PRESENCE_TERMS = [
  'staff',
  'team',
  'doctor',
  'doctors',
  'dentist',
  'dentists',
  'hygienist',
  'hygienists',
  'practitioner',
  'practitioners',
  'receptionist',
  'receptionists',
  'nurse',
  'nurses',
  'manager',
  'managers',
  'employee',
  'employees',
  'therapist',
  'therapists',
  'stylist',
  'stylists',
  'technician',
  'technicians',
  'mechanic',
  'mechanics',
  'chef',
  'chefs',
  'waiter',
  'waiters',
  'waitress',
  'waitresses',
  'consultant',
  'consultants',
  'specialist',
  'specialists',
  'personnel',
];

const STAFF_QUALITY_TERMS = [
  'friendly',
  'friendliness',
  'courteous',
  'courtesy',
  'polite',
  'politeness',
  'helpful',
  'attentive',
  'attention',
  'caring',
  'welcoming',
  'professional',
  'professionalism',
  'knowledgeable',
  'skilled',
  'expert',
  'thorough',
  'responsive',
  'accommodating',
  'compassionate',
  'respectful',
  'rude',
  'unhelpful',
  'dismissive',
];

const GENERIC_QUALITY_EVIDENCE_TERMS = [
  'nice',
  'good',
  'great',
  'excellent',
  'wonderful',
  'amazing',
  'fantastic',
  'best',
  'bad',
  'poor',
  'terrible',
  'awful',
  'horrible',
  'kind',
  'warm',
  'sweet',
  'supportive',
  'patient',
  'gentle',
  'considerate',
  'understanding',
  'reassuring',
  'informative',
  'clear',
  'pleasant',
  'lovely',
  'awesome',
  'superb',
  'fabulous',
  'exceptional',
  'impressive',
];

const STAFF_ACTION_TERMS = [
  'greet',
  'greeted',
  'greeting',
  'welcome',
  'welcomed',
  'welcoming',
  'explain',
  'explained',
  'explaining',
  'explanation',
  'answer',
  'answered',
  'answering',
  'assist',
  'assisted',
  'assistance',
  'help',
  'helped',
  'helping',
  'listen',
  'listened',
  'listening',
  'guide',
  'guided',
  'guidance',
  'inform',
  'informed',
  'advise',
  'advised',
  'advice',
  'follow up',
  'followed up',
  'following up',
  'check in',
  'checked in',
  'checking in',
  'took care',
  'take care',
  'taking care',
  'made me feel',
  'make me feel',
  'talk',
  'talked',
  'talking',
  'discuss',
  'discussed',
  'discussion',
  'conversation',
];

const CLEANLINESS_TERMS = [
  'clean',
  'cleaned',
  'cleaning',
  'cleanliness',
  'spotless',
  'hygienic',
  'hygiene',
  'sterile',
  'sterilized',
  'sanitized',
  'tidy',
  'dirty',
  'dirt',
  'mess',
  'messy',
  'dusty',
  'dust',
  'smell',
  'smelly',
  'odor',
  'odour',
  'stain',
  'stains',
  'filthy',
  'unhygienic',
];

const WAITING_TIME_TERMS = [
  'wait',
  'waited',
  'waiting',
  'delay',
  'delayed',
  'late',
  'quick',
  'quickly',
  'fast',
  'faster',
  'slow',
  'slowly',
  'prompt',
  'promptly',
  'timely',
  'on time',
  'turnaround',
  'minutes',
  'hours',
];

const PAIN_TERMS = [
  'pain',
  'painful',
  'painless',
  'pain-free',
  'hurt',
  'hurts',
  'hurting',
  'ache',
  'aching',
  'sore',
  'soreness',
  'discomfort',
];

const OUTCOME_TERMS = [
  'result',
  'results',
  'outcome',
  'outcomes',
  'worked',
  'works',
  'fixed',
  'cured',
  'healed',
  'recovered',
  'recovery',
  'relief',
  'improved',
  'improvement',
  'effective',
  'successful',
  'success',
  'solved',
  'better',
];

const COMFORT_TERMS = [
  'comfortable',
  'comforting',
  'relaxing',
  'relaxed',
  'at ease',
  'cozy',
  'cosy',
  'calm',
];

const PRICING_TERMS = [
  'price',
  'prices',
  'priced',
  'pricing',
  'cost',
  'costs',
  'paid',
  'pay',
  'charge',
  'charged',
  'bill',
  'fee',
  'fees',
  'affordable',
  'cheap',
  'expensive',
  'value',
  'money',
  'discount',
  'discounts',
  'deal',
  'deals',
  'good value',
  'great value',
  'value for money',
  'rupees',
  'dollars',
  '₹',
  '$',
  '€',
];

const FACILITY_TERMS = [
  'equipment',
  'machine',
  'machines',
  'facility',
  'facilities',
  'interior',
  'ambience',
  'ambiance',
  'atmosphere',
  'parking',
  'waiting room',
  'modern',
  'spacious',
  'luxurious',
];

const RECOMMENDATION_TERMS = [
  'recommend',
  'recommended',
  'recommendation',
  'must visit',
  'worth visiting',
  'best place',
  'five stars',
  '5 stars',
];

const GUARANTEE_TERMS = [
  'guarantee',
  'guaranteed',
  'warranty',
  'warranties',
  'assured',
  'promise',
  'promised',
];

const SCHEDULING_TERMS = [
  'appointment',
  'appointments',
  'booking',
  'bookings',
  'booked',
  'schedule',
  'scheduled',
  'scheduling',
  'availability',
  'walk-in',
  'walk in',
];

const CLAIM_CATEGORIES: ClaimCategory[] = [
  {
    id: 'staff_presence',
    terms: STAFF_PRESENCE_TERMS,
    evidenceTerms: STAFF_PRESENCE_TERMS,
  },
  {
    id: 'staff_quality',
    terms: STAFF_QUALITY_TERMS,
    evidenceTerms: [...STAFF_QUALITY_TERMS, ...GENERIC_QUALITY_EVIDENCE_TERMS],
    requiredEvidenceTerms: STAFF_PRESENCE_TERMS,
  },
  {
    id: 'staff_action',
    terms: STAFF_ACTION_TERMS,
    evidenceTerms: [...STAFF_ACTION_TERMS, 'helpful'],
  },
  {
    id: 'cleanliness',
    terms: CLEANLINESS_TERMS,
    evidenceTerms: CLEANLINESS_TERMS,
  },
  {
    id: 'waiting_time',
    terms: WAITING_TIME_TERMS,
    evidenceTerms: WAITING_TIME_TERMS,
  },
  {
    id: 'pain',
    terms: PAIN_TERMS,
    evidenceTerms: PAIN_TERMS,
  },
  {
    id: 'outcome',
    terms: OUTCOME_TERMS,
    evidenceTerms: OUTCOME_TERMS,
  },
  {
    id: 'comfort',
    terms: COMFORT_TERMS,
    evidenceTerms: COMFORT_TERMS,
  },
  {
    id: 'pricing',
    terms: PRICING_TERMS,
    evidenceTerms: PRICING_TERMS,
  },
  {
    id: 'facility',
    terms: FACILITY_TERMS,
    evidenceTerms: FACILITY_TERMS,
  },
  {
    id: 'recommendation',
    terms: RECOMMENDATION_TERMS,
    evidenceTerms: RECOMMENDATION_TERMS,
  },
  {
    id: 'guarantee',
    terms: GUARANTEE_TERMS,
    evidenceTerms: GUARANTEE_TERMS,
  },
  {
    id: 'scheduling',
    terms: SCHEDULING_TERMS,
    evidenceTerms: SCHEDULING_TERMS,
  },
];

const SERVICE_CONNECTOR_WORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'in',
  'my',
  'of',
  'on',
  'or',
  'our',
  'the',
  'to',
  'with',
  'your',
]);

const SERVICE_GENERIC_WORDS = new Set([
  'service',
  'services',
  'treatment',
  'treatments',
  'procedure',
  'procedures',
  'session',
  'sessions',
  'package',
  'packages',
]);

const CLAIM_TOKEN_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'of',
  'the',
]);

// Terms whose polarity should not be grounded by opposite-sentiment evidence.
const POSITIVE_CLAIM_TERMS = new Set([
  'friendly',
  'friendliness',
  'courteous',
  'courtesy',
  'polite',
  'politeness',
  'helpful',
  'attentive',
  'attention',
  'caring',
  'welcoming',
  'professional',
  'professionalism',
  'knowledgeable',
  'skilled',
  'expert',
  'thorough',
  'responsive',
  'accommodating',
  'compassionate',
  'respectful',
  'nice',
  'good',
  'great',
  'excellent',
  'wonderful',
  'amazing',
  'fantastic',
  'best',
  'kind',
  'warm',
  'sweet',
  'supportive',
  'patient',
  'gentle',
  'considerate',
  'understanding',
  'reassuring',
  'informative',
  'clear',
  'pleasant',
  'lovely',
  'awesome',
  'superb',
  'fabulous',
  'exceptional',
  'impressive',
  'clean',
  'cleaned',
  'cleaning',
  'cleanliness',
  'spotless',
  'hygienic',
  'hygiene',
  'sterile',
  'sterilized',
  'sanitized',
  'tidy',
  'quick',
  'quickly',
  'fast',
  'faster',
  'prompt',
  'promptly',
  'timely',
  'on time',
  'painless',
  'pain-free',
  'comfortable',
  'comforting',
  'relaxing',
  'relaxed',
  'at ease',
  'cozy',
  'cosy',
  'calm',
  'affordable',
  'cheap',
  'good value',
  'great value',
  'value for money',
  'worked',
  'works',
  'fixed',
  'cured',
  'healed',
  'recovered',
  'recovery',
  'relief',
  'improved',
  'improvement',
  'effective',
  'successful',
  'success',
  'solved',
  'better',
  'modern',
  'spacious',
  'luxurious',
  'recommend',
  'recommended',
  'recommendation',
  'must visit',
  'worth visiting',
  'best place',
  'five stars',
  '5 stars',
]);

const NEGATIVE_CLAIM_TERMS = new Set([
  'rude',
  'unhelpful',
  'dismissive',
  'bad',
  'poor',
  'terrible',
  'awful',
  'horrible',
  'dirty',
  'dirt',
  'mess',
  'messy',
  'dusty',
  'dust',
  'smell',
  'smelly',
  'odor',
  'odour',
  'stain',
  'stains',
  'filthy',
  'unhygienic',
  'wait',
  'waited',
  'waiting',
  'delay',
  'delayed',
  'late',
  'slow',
  'slowly',
  'pain',
  'painful',
  'hurt',
  'hurts',
  'hurting',
  'ache',
  'aching',
  'sore',
  'soreness',
  'discomfort',
  'expensive',
]);

// Safe action-to-quality paraphrases for positive staff qualities. Negative
// qualities intentionally have no derived evidence so opposite sentiment cannot
// ground them.
const STAFF_QUALITY_ACTION_EVIDENCE: Record<string, string[]> = {
  friendly: ['greeted', 'greeting', 'welcomed', 'welcoming', 'welcome'],
  welcoming: ['greeted', 'greeting', 'welcomed', 'welcome'],
  informative: ['explain', 'explained', 'explaining', 'explanation', 'informed', 'clear', 'clearly'],
  attentive: ['listen', 'listened', 'listening', 'attention'],
  caring: ['care', 'cared', 'cares'],
  supportive: ['support', 'supported', 'supporting'],
};

const NEGATION_PREFIX_TOKENS = new Set([
  'not',
  'no',
  'never',
  'without',
  'cannot',
  'hardly',
  'barely',
  'nothing',
  'none',
]);

const NEGATION_CONTRACTION_TOKENS = new Set([
  'aint',
  'arent',
  'cant',
  'couldnt',
  'didnt',
  'doesnt',
  'dont',
  'hadnt',
  'hasnt',
  'havent',
  'isnt',
  'mustnt',
  'neednt',
  'shouldnt',
  'wasnt',
  'werent',
  'wont',
  'wouldnt',
]);

const NEGATION_SKIP_TOKENS = new Set([
  'very',
  'so',
  'really',
  'too',
  'that',
  'particularly',
  'especially',
  'at',
  'all',
]);

function termPolarity(term: string): -1 | 0 | 1 {
  if (POSITIVE_CLAIM_TERMS.has(term)) return 1;
  if (NEGATIVE_CLAIM_TERMS.has(term)) return -1;
  return 0;
}

function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenize(text: string): string[] {
  return (
    normalizeText(text)
      .replace(/['’]/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

const IRREGULAR_TOKEN_FORMS: Record<string, string> = {
  teeth: 'tooth',
  feet: 'foot',
  children: 'child',
  women: 'woman',
  men: 'man',
  people: 'person',
  took: 'take',
  taken: 'take',
  made: 'make',
  felt: 'feel',
  gave: 'give',
  given: 'give',
  went: 'go',
  gone: 'go',
};

function canonicalTokenForm(token: string): string {
  return IRREGULAR_TOKEN_FORMS[token] ?? token;
}

/**
 * Conservative English suffix normalization used only to compare words from the same
 * feedback/draft (for example helped/helpful, clean/cleaning, installation/installed).
 * Short stems are only adjusted when they follow a regular consonant-vowel-consonant
 * silent-e pattern such as care/caring or use/using, avoiding arbitrary short-stem
 * collisions.
 */
function stemToken(token: string): string {
  let t = token;
  if (!/^[a-z]+$/.test(t) || t.length <= 3) return t;

  if (t.endsWith('ies') && t.length > 4) {
    t = `${t.slice(0, -3)}y`;
  } else if (
    t.endsWith('es') &&
    t.length > 4 &&
    /(?:s|x|z|ch|sh)es$/.test(t)
  ) {
    t = t.slice(0, -2);
  } else if (t.endsWith('s') && !t.endsWith('ss') && t.length > 3) {
    t = t.slice(0, -1);
  }

  if (t.endsWith('ing') && t.length - 3 >= 4) {
    t = t.slice(0, -3);
  } else if (t.endsWith('ed') && t.length - 2 >= 4) {
    t = t.slice(0, -2);
  } else if (t.endsWith('ing') && t.length >= 5) {
    // Short silent-e forms: caring -> care, using -> use.
    const base = t.slice(0, -3);
    t = /^(?:[^aeiouwxy][aeiou][^aeiouwxy]|[aeiou][^aeiouwxy])$/.test(base)
      ? `${base}e`
      : base;
  } else if (t.endsWith('ed') && t.length >= 4) {
    const base = t.slice(0, -2);
    t = /^(?:[^aeiouwxy][aeiou][^aeiouwxy]|[aeiou][^aeiouwxy])$/.test(base)
      ? `${base}e`
      : base;
  } else if (t.endsWith('ful') && t.length - 3 >= 4) {
    t = t.slice(0, -3);
  } else if (t.endsWith('ation') && t.length - 5 >= 4) {
    t = t.slice(0, -5);
  } else if (t.endsWith('ment') && t.length - 4 >= 4) {
    t = t.slice(0, -4);
  }

  return canonicalTokenForm(t);
}

function tokensEquivalent(a: string, b: string): boolean {
  const canonicalA = canonicalTokenForm(a);
  const canonicalB = canonicalTokenForm(b);
  if (canonicalA === canonicalB) return true;
  const stemA = stemToken(canonicalA);
  const stemB = stemToken(canonicalB);
  if (stemA === stemB) return true;
  // Handle consonant doubling from inflections such as ship/shipping, hop/hopping,
  // or stop/stopped.
  if (
    stemA.length === stemB.length + 1 &&
    stemA.startsWith(stemB) &&
    stemA.slice(-1) === stemB.slice(-1)
  ) {
    return true;
  }
  if (
    stemB.length === stemA.length + 1 &&
    stemB.startsWith(stemA) &&
    stemB.slice(-1) === stemA.slice(-1)
  ) {
    return true;
  }
  if (stemA.length < 4 || stemB.length < 4) return false;
  // Handle common silent-e forms such as guide/guided and welcome/welcoming.
  if (`${stemA}e` === stemB || `${stemB}e` === stemA) return true;
  return false;
}

function containsTerm(normalizedText: string, term: string): boolean {
  const normalizedTerm = normalizeText(term);
  if (!normalizedTerm || !normalizedText) return false;

  if (/^[a-z0-9\s'&-]+$/.test(normalizedTerm)) {
    const pattern = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedTerm)}(?:$|[^a-z0-9])`,
      'i'
    );
    return pattern.test(normalizedText);
  }

  return normalizedText.includes(normalizedTerm);
}

function isNegatedAt(tokens: string[], index: number): boolean {
  let cursor = index - 1;
  let skipped = 0;
  while (cursor >= 0 && skipped < 3) {
    const previous = tokens[cursor]!;
    if (NEGATION_SKIP_TOKENS.has(previous)) {
      cursor--;
      skipped++;
      continue;
    }
    return (
      NEGATION_PREFIX_TOKENS.has(previous) || NEGATION_CONTRACTION_TOKENS.has(previous)
    );
  }
  return false;
}

interface TermOccurrence {
  negated: boolean;
}

/**
 * Finds matching term occurrences while tolerating simple inflections and derived
 * forms (for example "helped" grounding "helpful"). Multi-word terms require their
 * meaningful words in sequence so scattered unrelated words elsewhere in the text
 * cannot match an unreported phrase.
 */
function findTermOccurrences(normalizedText: string, term: string): TermOccurrence[] {
  const termTokens = tokenize(term).filter((token) => !CLAIM_TOKEN_STOPWORDS.has(token));
  if (termTokens.length === 0) {
    return containsTerm(normalizedText, term) ? [{ negated: false }] : [];
  }

  const allTokens = tokenize(normalizedText);
  const entries: Array<{ token: string; index: number }> = [];
  for (let index = 0; index < allTokens.length; index++) {
    const token = allTokens[index]!;
    if (!CLAIM_TOKEN_STOPWORDS.has(token)) {
      entries.push({ token, index });
    }
  }
  if (entries.length === 0) return [];

  const occurrences: TermOccurrence[] = [];
  if (termTokens.length === 1) {
    for (const { token, index } of entries) {
      if (tokensEquivalent(termTokens[0]!, token)) {
        occurrences.push({ negated: isNegatedAt(allTokens, index) });
      }
    }
    return occurrences;
  }

  for (let start = 0; start <= entries.length - termTokens.length; start++) {
    let matches = true;
    for (let offset = 0; offset < termTokens.length; offset++) {
      if (!tokensEquivalent(termTokens[offset]!, entries[start + offset]!.token)) {
        matches = false;
        break;
      }
    }
    if (matches) {
      occurrences.push({ negated: isNegatedAt(allTokens, entries[start]!.index) });
    }
  }

  return occurrences;
}

/**
 * Grounds a lexicon term against source feedback when the source states it in the
 * affirmative. Directly negated source wording (for example "not clean" or
 * "wasn't clean") does not ground an affirmative draft claim.
 */
function sourceContainsTerm(sourceNormalized: string, term: string): boolean {
  return findTermOccurrences(sourceNormalized, term).some((occurrence) => !occurrence.negated);
}

function findDraftTermMatch(
  text: string,
  terms: string[]
): { term: string; negated: boolean } | null {
  for (const term of terms) {
    const occurrences = findTermOccurrences(text, term);
    if (occurrences.length === 0) continue;
    return {
      term,
      negated: occurrences.every((occurrence) => occurrence.negated),
    };
  }
  return null;
}

function semanticPolarity(term: string, negated: boolean): -1 | 0 | 1 {
  const polarity = termPolarity(term);
  if (polarity === 0) return 0;
  return (negated ? -polarity : polarity) as -1 | 1;
}

/**
 * Checks whether the source grounds a draft claim, preserving both negation and
 * positive/negative sentiment. Neutral evidence terms (staff presence, actions)
 * only ground affirmative wording. Positive/negative evidence must match the
 * semantic polarity of the draft occurrence, so "not clean" cannot ground "clean",
 * "clean" cannot ground "dirty", and "not friendly" can ground "rude".
 */
function sourceSupportsClaimTerm(
  sourceNormalized: string,
  evidenceTerm: string,
  draftPolarity: -1 | 0 | 1,
  draftNegated: boolean
): boolean {
  const occurrences = findTermOccurrences(sourceNormalized, evidenceTerm);
  if (occurrences.length === 0) return false;
  const evidencePolarity = termPolarity(evidenceTerm);

  return occurrences.some(({ negated }) => {
    if (draftPolarity !== 0) {
      if (evidencePolarity === 0) return !negated;
      return semanticPolarity(evidenceTerm, negated) === draftPolarity;
    }
    return negated === draftNegated;
  });
}

function stripProtectedNames(
  normalizedText: string,
  names: Array<string | null | undefined>
): string {
  let result = normalizedText;
  for (const name of names) {
    if (!name) continue;
    const normalizedName = normalizeText(name);
    if (normalizedName.length < 2) continue;
    const boundaryPattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])${escapeRegExp(normalizedName)}(?=$|[^\\p{L}\\p{N}])`,
      'gu'
    );
    result = result.replace(boundaryPattern, '$1 ');
  }
  return result.replace(/\s+/g, ' ').trim();
}

function tokenWindowMatchesCompactService(
  draftTokens: string[],
  compactService: string,
  maxWindow: number
): boolean {
  if (compactService.length < 4) return false;
  const stemmedCompact = stemToken(compactService);

  for (let size = 1; size <= maxWindow; size++) {
    for (let start = 0; start + size <= draftTokens.length; start++) {
      const joined = draftTokens.slice(start, start + size).join('');
      if (joined === compactService) return true;
      if (/^[a-z]+$/.test(joined) && stemToken(joined) === stemmedCompact) return true;
    }
  }

  return false;
}

function isGenericServiceWord(token: string): boolean {
  return SERVICE_GENERIC_WORDS.has(token);
}

function serviceTokenMatches(requiredToken: string, draftToken: string): boolean {
  const requiredIsGeneric = isGenericServiceWord(requiredToken);
  const draftIsGeneric = isGenericServiceWord(draftToken);

  if (requiredIsGeneric || draftIsGeneric) {
    return requiredIsGeneric && draftIsGeneric;
  }
  return tokensEquivalent(requiredToken, draftToken);
}

function serviceRequiredTokens(service: string): string[] {
  const serviceTokens = tokenize(service);
  if (serviceTokens.length === 0) return [];

  const connectorFiltered = serviceTokens.filter((token) => !SERVICE_CONNECTOR_WORDS.has(token));
  const informationalTokens = connectorFiltered.length > 0 ? connectorFiltered : serviceTokens;
  const distinctiveTokens = informationalTokens.filter(
    (token) => !isGenericServiceWord(token)
  );

  // Allow omitting generic descriptors such as "treatment" or "service" only when
  // at least two distinctive tokens remain. Otherwise every token is required.
  return distinctiveTokens.length >= 2 ? distinctiveTokens : informationalTokens;
}

function tokensContainAllRequired(
  windowTokens: string[],
  requiredTokens: string[]
): boolean {
  return requiredTokens.every((requiredToken) =>
    windowTokens.some((token) => serviceTokenMatches(requiredToken, token))
  );
}

function windowContainsRequiredServiceTokens(
  tokens: string[],
  requiredTokens: string[],
  maxWindow: number
): boolean {
  if (requiredTokens.length === 0) return true;
  if (tokens.length === 0) return false;
  const windowLimit = Math.min(tokens.length, maxWindow);
  for (let size = 1; size <= windowLimit; size++) {
    for (let start = 0; start + size <= tokens.length; start++) {
      if (tokensContainAllRequired(tokens.slice(start, start + size), requiredTokens)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether a selected service is reflected in a draft. Exact names always match;
 * otherwise punctuation, compound-word spacing, possessives, simple inflections, word
 * order, and omitted generic service nouns (for example "Root Canal Treatment" ->
 * "root canal procedure") are tolerated when the service words appear together in a
 * bounded phrase. Generic nouns cannot replace distinctive service words.
 */
function draftReflectsService(draftNormalized: string, draftTokens: string[], service: string): boolean {
  const normalizedService = normalizeText(service);
  if (!normalizedService) return true;
  if (containsTerm(draftNormalized, normalizedService)) return true;

  const serviceTokens = tokenize(service);
  if (serviceTokens.length === 0) return true;

  const compactService = serviceTokens.join('');
  const maxCompactWindow = Math.min(draftTokens.length, Math.max(3, serviceTokens.length + 1));
  if (tokenWindowMatchesCompactService(draftTokens, compactService, maxCompactWindow)) {
    return true;
  }

  const requiredTokens = serviceRequiredTokens(service);
  if (requiredTokens.length === 0) return true;

  return windowContainsRequiredServiceTokens(
    draftTokens,
    requiredTokens,
    requiredTokens.length + 3
  );
}

function tokenizeWithSpans(text: string): Array<{ token: string; start: number; end: number }> {
  const spans: Array<{ token: string; start: number; end: number }> = [];
  const regex = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    spans.push({ token: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

/**
 * Removes recognized selected-service phrases and their token-order/inflection variants
 * from normalized draft/source text before claim lexicon matching. This prevents a
 * service name such as "Teeth Cleaning" from being mistaken for an unreported
 * cleanliness claim when the draft refers to "tooth cleaning".
 */
function stripServiceReferences(normalizedText: string, services: string[] | undefined): string {
  if (!services || services.length === 0 || !normalizedText) return normalizedText;

  let result = normalizedText.replace(/['’]/g, '');
  for (const service of services) {
    const requiredTokens = serviceRequiredTokens(service);
    // Single-token service names are already removed exactly via stripProtectedNames.
    // Only strip broader token/inflection variants for multi-word service names so a
    // single generic word such as "Cleaning" cannot hide a cleanliness claim.
    if (requiredTokens.length < 2) continue;
    const maxWindow = requiredTokens.length + 3;

    let changed = true;
    while (changed) {
      changed = false;
      const spans = tokenizeWithSpans(result);
      const maxSize = Math.min(spans.length, maxWindow);
      let foundRange: { start: number; end: number } | null = null;
      for (let size = 1; size <= maxSize && !foundRange; size++) {
        for (let index = 0; index + size <= spans.length; index++) {
          const windowTokens = spans
            .slice(index, index + size)
            .map((span) => span.token);
          if (tokensContainAllRequired(windowTokens, requiredTokens)) {
            foundRange = {
              start: spans[index]!.start,
              end: spans[index + size - 1]!.end,
            };
            break;
          }
        }
      }
      if (foundRange) {
        result =
          result.slice(0, foundRange.start) +
          ' '.repeat(foundRange.end - foundRange.start) +
          result.slice(foundRange.end);
        changed = true;
      }
    }
  }

  return result.replace(/\s+/g, ' ').trim();
}

/**
 * Returns the first unsupported claim category found in the draft, or null when
 * every detected claim category is grounded in the customer's written feedback.
 */
export function findUnsupportedClaim(
  draft: string,
  sourceText: string,
  context: OutputGroundingContext
): UnsupportedClaim | null {
  const protectedNames = [
    context.businessName,
    context.locationName,
    ...(context.services ?? []),
  ];

  const draftForCheck = stripServiceReferences(
    stripProtectedNames(normalizeText(draft), protectedNames),
    context.services
  );
  const sourceForCheck = context.hasWrittenFeedback
    ? stripServiceReferences(
        stripProtectedNames(normalizeText(sourceText), protectedNames),
        context.services
      )
    : '';

  for (const category of CLAIM_CATEGORIES) {
    const match = findDraftTermMatch(draftForCheck, category.terms);
    if (!match) continue;

    const matchedTerm = match.term;
    const draftNegated = match.negated;
    const draftPolarity = semanticPolarity(matchedTerm, draftNegated);

    if (!context.hasWrittenFeedback) {
      return { category: category.id, term: matchedTerm };
    }

    // A term the customer explicitly wrote (or a simple inflection of it) is
    // grounded regardless of category heuristics, as long as negation and
    // positive/negative polarity are preserved. This permits direct paraphrases
    // such as "thorough service", "staff helped" -> "helpful staff", or
    // "not clean" -> "not clean" without allowing "not clean" -> "clean".
    if (
      sourceSupportsClaimTerm(sourceForCheck, matchedTerm, draftPolarity, draftNegated)
    ) {
      continue;
    }

    const hasEvidence = category.evidenceTerms.some((term) =>
      sourceSupportsClaimTerm(sourceForCheck, term, draftPolarity, draftNegated)
    );
    const derivedEvidence =
      category.id === 'staff_quality' && draftPolarity > 0 && !draftNegated
        ? STAFF_QUALITY_ACTION_EVIDENCE[matchedTerm]
        : undefined;
    const hasDerivedEvidence =
      derivedEvidence?.some((term) => sourceContainsTerm(sourceForCheck, term)) ?? false;
    if (!hasEvidence && !hasDerivedEvidence) {
      return { category: category.id, term: matchedTerm };
    }

    if (category.requiredEvidenceTerms) {
      const hasRequiredEvidence = category.requiredEvidenceTerms.some((term) =>
        sourceSupportsClaimTerm(sourceForCheck, term, draftPolarity, draftNegated)
      );
      if (!hasRequiredEvidence) {
        return { category: category.id, term: matchedTerm };
      }
    }
  }

  return null;
}

/**
 * In structured-only (no written feedback) drafts, every selected service name
 * must be reflected. Exact names and punctuation/word-form variants are accepted,
 * while genuinely omitted selected services are rejected.
 */
export function findMissingSelectedService(
  draft: string,
  services: string[] | undefined
): string | null {
  if (!services || services.length === 0) return null;
  const normalizedDraft = normalizeText(draft);
  const draftTokens = tokenize(draft);

  for (const service of services) {
    const normalizedService = normalizeText(service);
    if (!normalizedService) continue;
    if (!draftReflectsService(normalizedDraft, draftTokens, service)) {
      return service;
    }
  }

  return null;
}
