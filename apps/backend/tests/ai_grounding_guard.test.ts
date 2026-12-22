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
