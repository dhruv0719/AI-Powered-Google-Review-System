import { describe, it, expect } from 'vitest';
import { OutputValidationPipeline } from '../src/ai/output_validator.js';
import { findMissingSelectedService } from '../src/ai/grounding_guard.js';

describe('Deterministic grounding guard', () => {
  describe('No written feedback (rating and selected services only)', () => {
    it('accepts a draft composed from rating sentiment, verified business context, and every selected service', () => {
      const res = OutputValidationPipeline.validate(
        'I had a great experience with Ceramic Coating and PPF Installation at Apex Car Care.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic Coating', 'PPF Installation'],
          businessName: 'Apex Car Care',
          locationName: 'Adajan Showroom',
        }
      );

      expect(res.isValid).toBe(true);
    });

    it.each([
      ['staff presence', 'The staff were welcoming during my Ceramic Coating service.'],
      ['doctor behaviour', 'The doctor explained every step of my Ceramic Coating service.'],
      ['cleanliness', 'The studio was spotless after my Ceramic Coating service.'],
      ['waiting time', 'The Ceramic Coating service was quick.'],
      ['outcome', 'I am happy with the results of my Ceramic Coating service.'],
      ['pain', 'My Ceramic Coating service was painless.'],
      ['pricing', 'The Ceramic Coating service was affordable.'],
      ['facility', 'The Ceramic Coating service used modern equipment.'],
      ['guarantee', 'My Ceramic Coating service came with a warranty.'],
      ['recommendation', 'I highly recommend the Ceramic Coating service.'],
      ['comfort', 'The Ceramic Coating service was relaxing.'],
      ['scheduling', 'Booking my Ceramic Coating service was easy.'],
      ['staff quality', 'The Ceramic Coating service was professional.'],
      ['staff action', 'They greeted me before my Ceramic Coating service.'],
    ])('rejects an unreported %s claim', (_label, draft) => {
      const res = OutputValidationPipeline.validate(draft, '', 5, null, {
        hasWrittenFeedback: false,
        services: ['Ceramic Coating'],
      });

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }
    });

    it('accepts rating-and-service-only drafts with one selected service and with multiple selected services', () => {
      const single = OutputValidationPipeline.validate(
        'I had a great experience with Ceramic Coating.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic Coating'],
        }
      );
      expect(single.isValid).toBe(true);

      const multiple = OutputValidationPipeline.validate(
        'I had a great experience with Ceramic Coating and PPF Installation.',
        '',
        4,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic Coating', 'PPF Installation'],
        }
      );
      expect(multiple.isValid).toBe(true);
    });

    it.each([
      ['Ceramic Coating', 'I had a great experience with ceramic-coating.'],
      ['PPF Installation', 'I had a great experience with ppf install.'],
      ['Root Canal Treatment', 'I had a great experience with a root canal procedure.'],
      ['Consultation', 'I had a great experience with a consult.'],
      ['Teeth Cleaning', 'I had a great experience with a tooth cleaning.'],
      ['Teeth Whitening', 'I had a great experience with whitening of teeth.'],
      ['X-Ray', 'I had a great experience with an xray.'],
      ['Dental Checkup', 'I had a great experience with a dental check-up.'],
      ["Women's Haircut", 'I had a great experience with a woman haircut.'],
    ])('accepts a grounded paraphrase of selected service %s', (service, draft) => {
      const res = OutputValidationPipeline.validate(draft, '', 5, null, {
        hasWrittenFeedback: false,
        services: [service],
      });

      expect(res.isValid).toBe(true);
    });

    it('rejects a draft that omits a selected service', () => {
      const res = OutputValidationPipeline.validate(
        'I had a great experience with Ceramic Coating and the staff were friendly.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic Coating', 'PPF Installation'],
        }
      );

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('MISSING_SELECTED_SERVICE');
      }

      const cleanOmission = OutputValidationPipeline.validate(
        'I had a great overall experience during my visit.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic Coating', 'PPF Installation'],
        }
      );
      expect(cleanOmission.isValid).toBe(false);
      if (!cleanOmission.isValid) {
        expect(cleanOmission.reasonCode).toBe('MISSING_SELECTED_SERVICE');
      }
    });

    it('rejects genuinely omitted services instead of matching short substrings or scattered words', () => {
      expect(
        findMissingSelectedService('The service was boiled nicely.', ['Oil'])
      ).toBe('Oil');
      expect(
        findMissingSelectedService('The clinic was clean and calm.', ['Clay'])
      ).toBe('Clay');
      expect(
        findMissingSelectedService(
          'The clinic was clean and I really liked the smile of the dentist.',
          ['Clean Smile']
        )
      ).toBe('Clean Smile');
      expect(
        findMissingSelectedService('I went for a dental exam.', ['Dental Checkup'])
      ).toBe('Dental Checkup');
    });

    it('matches selected services case-insensitively with normalized whitespace', () => {
      expect(findMissingSelectedService('I had a great experience with ceramic coating.', ['Ceramic  Coating'])).toBeNull();

      const res = OutputValidationPipeline.validate(
        'I had a great experience with ceramic coating.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Ceramic  Coating'],
        }
      );
      expect(res.isValid).toBe(true);
    });

    it('preserves negative rating sentiment for no-feedback drafts using selected services', () => {
      const negative = OutputValidationPipeline.validate(
        'I was not satisfied with my Dinner Service experience.',
        '',
        1,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Dinner Service'],
        }
      );
      expect(negative.isValid).toBe(true);

      const inverted = OutputValidationPipeline.validate(
        'Amazing experience! Highly recommend!',
        '',
        1,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Dinner Service'],
        }
      );
      expect(inverted.isValid).toBe(false);
      if (!inverted.isValid) {
        expect(inverted.reasonCode).toBe('SENTIMENT_INVERSION_DETECTED');
      }
    });

    it('does not let a single-word service name hide an invented cleanliness claim', () => {
      const res = OutputValidationPipeline.validate(
        'The room was clean after my Cleaning.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Cleaning'],
        }
      );

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }
    });

    it('does not treat claim-like words inside verified business, location, or service names as unsupported claims', () => {
      const res = OutputValidationPipeline.validate(
        'I visited Clean Care Clinic at Modern Smiles Dental for my Warranty Check.',
        '',
        5,
        null,
        {
          hasWrittenFeedback: false,
          services: ['Warranty Check'],
          businessName: 'Modern Smiles Dental',
          locationName: 'Clean Care Clinic',
        }
      );

      expect(res.isValid).toBe(true);
    });
  });

  describe('Meaningful written feedback', () => {
    it('accepts meaningful short feedback as grounding context', () => {
      const res = OutputValidationPipeline.validate(
        'I had a great experience with Ceramic Coating.',
        'Great!',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Ceramic Coating'],
        }
      );

      expect(res.isValid).toBe(true);
    });

    it.each([
      [
        'Staff helped me and the clinic was clean.',
        'The team was helpful and the office was spotless.',
      ],
      [
        'The staff cared about my comfort.',
        'The staff were caring and attentive.',
      ],
      [
        'The dentist greeted me and explained the treatment.',
        'The doctor welcomed me and explained everything clearly.',
      ],
      [
        'The doctor cared for me and listened carefully.',
        'The dentist was caring and attentive.',
      ],
      [
        'They cleaned the room thoroughly.',
        'The room was clean.',
      ],
      [
        'The staff followed up promptly.',
        'The team followed up quickly.',
      ],
      [
        'The team was helpful.',
        'The staff were helpful.',
      ],
    ])(
      'accepts valid paraphrase/derived-form draft: %s -> %s',
      (feedback, draft) => {
        const res = OutputValidationPipeline.validate(
          draft,
          feedback,
          5,
          null,
          {
            hasWrittenFeedback: true,
            services: ['Dinner Service'],
          }
        );

        expect(res.isValid).toBe(true);
      }
    );

    it('rejects opposite-sentiment or negated claims despite request-based evidence', () => {
      const oppositeCases: Array<{
        draft: string;
        feedback: string;
        rating: number;
      }> = [
        {
          draft: 'The clinic was spotless.',
          feedback: 'The clinic was dirty.',
          rating: 1,
        },
        {
          draft: 'The clinic was dirty.',
          feedback: 'The clinic was spotless.',
          rating: 5,
        },
        {
          draft: 'The staff were friendly.',
          feedback: 'The staff were rude.',
          rating: 1,
        },
        {
          draft: 'The staff were rude.',
          feedback: 'The staff were friendly.',
          rating: 5,
        },
        {
          draft: 'The service was painless.',
          feedback: 'The service was painful.',
          rating: 1,
        },
        {
          draft: 'The staff were friendly.',
          feedback: 'The staff were not friendly.',
          rating: 1,
        },
      ];

      for (const testCase of oppositeCases) {
        const res = OutputValidationPipeline.validate(
          testCase.draft,
          testCase.feedback,
          testCase.rating,
          null,
          {
            hasWrittenFeedback: true,
            services: ['Dinner Service'],
          }
        );

        expect(res.isValid, `${testCase.feedback} -> ${testCase.draft}`).toBe(false);
        if (!res.isValid) {
          expect(res.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
        }
      }
    });

    it('accepts negative paraphrases that preserve reported negation and sentiment', () => {
      const negated = OutputValidationPipeline.validate(
        'The staff were not friendly.',
        'The staff were not friendly.',
        1,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );
      expect(negated.isValid).toBe(true);

      const negationParaphrase = OutputValidationPipeline.validate(
        'The clinic was dirty.',
        'The clinic was not clean.',
        1,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );
      expect(negationParaphrase.isValid).toBe(true);
    });

    it('detects unsupported claims written with spaced/hyphenated variants', () => {
      const res = OutputValidationPipeline.validate(
        'The service was pain free.',
        'The food was tasty.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }
    });

    it('rejects invented staff actions and cleanliness claims not present in feedback', () => {
      const staffAction = OutputValidationPipeline.validate(
        'The waiter greeted us warmly and the pasta was tasty.',
        'The pasta was tasty.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );
      expect(staffAction.isValid).toBe(false);
      if (!staffAction.isValid) {
        expect(staffAction.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }

      const cleanliness = OutputValidationPipeline.validate(
        'The clinic was spotless and the pasta was tasty.',
        'The pasta was tasty.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );
      expect(cleanliness.isValid).toBe(false);
      if (!cleanliness.isValid) {
        expect(cleanliness.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }
    });

    it('accepts a grounded paraphrase of reported observations', () => {
      const res = OutputValidationPipeline.validate(
        'I found the pasta tasty and the service attentive.',
        'The pasta was tasty and the service was attentive.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );

      expect(res.isValid).toBe(true);
    });

    it('allows a directly reported quality term even when no staff-presence wording exists', () => {
      const res = OutputValidationPipeline.validate(
        'The styling work was attentive.',
        'Attentive styling work.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Styling'],
        }
      );

      expect(res.isValid).toBe(true);
    });

    it('rejects a claim category not present in the reported feedback', () => {
      const res = OutputValidationPipeline.validate(
        'The pasta was tasty and the staff were friendly.',
        'The pasta was tasty.',
        5,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('UNSUPPORTED_CLAIM_DETECTED');
      }
    });

    it('still reports sentiment inversion before deterministic grounding failures', () => {
      const res = OutputValidationPipeline.validate(
        'Amazing service! The waiter was friendly.',
        'The food was terrible and the staff was rude.',
        1,
        null,
        {
          hasWrittenFeedback: true,
          services: ['Dinner Service'],
        }
      );

      expect(res.isValid).toBe(false);
      if (!res.isValid) {
        expect(res.reasonCode).toBe('SENTIMENT_INVERSION_DETECTED');
      }
    });
  });
});
