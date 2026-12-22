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

function normalizeText(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function stripProtectedNames(
  normalizedText: string,
  names: Array<string | null | undefined>
): string {
  let result = normalizedText;
  for (const name of names) {
    if (!name) continue;
    const normalizedName = normalizeText(name);
    if (normalizedName.length < 2) continue;
    result = result.replace(new RegExp(escapeRegExp(normalizedName), 'g'), ' ');
  }
  return result.replace(/\s+/g, ' ').trim();
}

function findMatchingTerm(text: string, terms: string[]): string | null {
  for (const term of terms) {
    if (containsTerm(text, term)) {
      return term;
    }
  }
  return null;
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

  const draftForCheck = stripProtectedNames(normalizeText(draft), protectedNames);
  const sourceForCheck = context.hasWrittenFeedback
    ? stripProtectedNames(normalizeText(sourceText), protectedNames)
    : '';

  for (const category of CLAIM_CATEGORIES) {
    const matchedTerm = findMatchingTerm(draftForCheck, category.terms);
    if (!matchedTerm) continue;

    if (!context.hasWrittenFeedback) {
      return { category: category.id, term: matchedTerm };
    }

    // A term the customer explicitly wrote is grounded regardless of category
    // heuristics. This permits direct paraphrases such as "thorough service".
    if (containsTerm(sourceForCheck, matchedTerm)) {
      continue;
    }

    const hasEvidence = category.evidenceTerms.some((term) =>
      containsTerm(sourceForCheck, term)
    );
    if (!hasEvidence) {
      return { category: category.id, term: matchedTerm };
    }

    if (category.requiredEvidenceTerms) {
      const hasRequiredEvidence = category.requiredEvidenceTerms.some((term) =>
        containsTerm(sourceForCheck, term)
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
 * must be reflected. Comparison is case-insensitive and whitespace-normalized.
 */
export function findMissingSelectedService(
  draft: string,
  services: string[] | undefined
): string | null {
  if (!services || services.length === 0) return null;
  const normalizedDraft = normalizeText(draft);

  for (const service of services) {
    const normalizedService = normalizeText(service);
    if (!normalizedService) continue;
    if (!normalizedDraft.includes(normalizedService)) {
      return service;
    }
  }

  return null;
}
