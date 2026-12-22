import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { publicApi, PublicApiError } from './publicApi.js';

describe('publicApi service', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('resolvePublicCampaign', () => {
    it('should resolve campaign successfully', async () => {
      const mockDTO = {
        tenant: { displayName: 'Harsh Custom Car Accessories', brandColor: '#2563EB' },
        location: {
          name: 'Main Showroom',
          address: '123 Ring Road',
          city: 'Surat',
          googleReviewUrl: 'https://g.page/r/test/review',
        },
        services: [{ id: 'srv_1', name: 'Ceramic Coating' }],
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockDTO,
      } as Response);

      const result = await publicApi.resolvePublicCampaign('q_validCampaignCode1234');

      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/q_validCampaignCode1234',
        expect.objectContaining({
          credentials: 'include',
        })
      );
      // Bodyless GET requests must NOT declare Content-Type: application/json
      const lastCall = (globalThis.fetch as any).mock.calls[0];
      expect(lastCall[1]?.headers?.['Content-Type']).toBeUndefined();
      expect(result).toEqual(mockDTO);
    });

    it('should throw PublicApiError with 404 when campaign is not found', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({
          error: {
            code: 'CAMPAIGN_NOT_FOUND',
            message: 'QR campaign not found or invalid',
          },
        }),
      } as Response);

      await expect(publicApi.resolvePublicCampaign('q_nonexistent1234567890')).rejects.toThrow(
        PublicApiError
      );

      try {
        await publicApi.resolvePublicCampaign('q_nonexistent1234567890');
      } catch (err: any) {
        expect(err.statusCode).toBe(404);
        expect(err.code).toBe('CAMPAIGN_NOT_FOUND');
        expect(err.message).toBe('QR campaign not found or invalid');
      }
    });

    it('should throw PublicApiError with 429 when rate limited', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        json: async () => ({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please try again later.',
          },
        }),
      } as Response);

      try {
        await publicApi.resolvePublicCampaign('q_ratelimited1234567890');
      } catch (err: any) {
        expect(err).toBeInstanceOf(PublicApiError);
        expect(err.statusCode).toBe(429);
        expect(err.code).toBe('RATE_LIMITED');
      }
    });

    it('should encode URL parameters properly', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      } as Response);

      await publicApi.resolvePublicCampaign('code with spaces');
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/code%20with%20spaces',
        expect.anything()
      );
    });
  });

  describe('createPublicSession', () => {
    it('should issue POST request with credentials included and avoid sending Content-Type for bodyless request', async () => {
      const mockResponse = {
        expiresAt: new Date().toISOString(),
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await publicApi.createPublicSession('q_campaignCode12345678');

      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/q_campaignCode12345678/sessions',
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
        })
      );
      const call = (globalThis.fetch as any).mock.calls[0];
      expect(call[1]?.headers?.['Content-Type']).toBeUndefined();
      expect(call[1]?.body).toBeUndefined();
      expect(result).toEqual(mockResponse);
    });

    it('should retry on transient 502/503/504 errors and succeed when backend responds with 200', async () => {
      const mockResponse = {
        expiresAt: new Date().toISOString(),
      };

      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        if (calls === 1) {
          return {
            ok: false,
            status: 502,
            json: async () => ({ error: { message: 'Bad Gateway' } }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => mockResponse,
        } as Response;
      });

      const result = await publicApi.createPublicSession('q_campaignCode12345678', {
        retryDelays: [5],
      });

      expect(calls).toBe(2);
      expect(result).toEqual(mockResponse);
    });

    it('should NOT retry createPublicSession on non-transient 400 or 404 errors', async () => {
      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { code: 'CAMPAIGN_NOT_FOUND', message: 'Not found' } }),
        } as Response;
      });

      await expect(
        publicApi.createPublicSession('q_invalidCode', { retryDelays: [5, 5] })
      ).rejects.toThrow(PublicApiError);

      expect(calls).toBe(1); // Exact single call
    });

    it('should respect abort signal during session retry', async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        publicApi.createPublicSession('q_code', { signal: controller.signal })
      ).rejects.toThrow();
    });
  });

  describe('submitPublicFeedback', () => {
    it('should issue POST request with feedback payload', async () => {
      const mockResponse = {
        success: true,
        feedbackId: 'fb_12345',
        message: 'Feedback received',
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const payload = {
        rating: 5,
        serviceIds: ['srv_1'],
        feedbackText: 'Outstanding service!',
        consentGiven: true as const,
      };

      const result = await publicApi.submitPublicFeedback('q_campaignCode12345678', payload);

      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/q_campaignCode12345678/feedback',
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
          body: JSON.stringify(payload),
        })
      );
      expect(result).toEqual(mockResponse);
    });
  });

  describe('generateAiDraft', () => {
    const mockRequestPayload = {
      clientDraftId: 'c1234567-89ab-4cde-8f01-23456789abcd',
      feedback: 'The service was prompt, professional, and very thorough.',
      rating: 5,
      serviceIds: ['s1234567-89ab-4cde-8f01-23456789abcd'],
      language: 'en',
    };

    it('should issue POST request with credentials, JSON headers, and payload', async () => {
      const mockResponse = {
        status: 'generated' as const,
        draft: 'I had an exceptional experience with prompt, professional service.',
        generationsRemaining: 2,
        isReplay: false,
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await publicApi.generateAiDraft('q_campaignCode12345678', mockRequestPayload);

      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/q_campaignCode12345678/generate-draft',
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
          headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(mockRequestPayload),
        })
      );
      expect(result).toEqual(mockResponse);
    });

    it('should safely encode campaign code with special characters', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'generated',
          draft: 'Polished text',
          generationsRemaining: 2,
          isReplay: false,
        }),
      } as Response);

      await publicApi.generateAiDraft('code with spaces/and?symbols', mockRequestPayload);

      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/v1/public/qr/code%20with%20spaces%2Fand%3Fsymbols/generate-draft',
        expect.anything()
      );
    });

    it('should return successful generated draft response DTO', async () => {
      const mockResponse = {
        status: 'generated' as const,
        draft: 'Polished draft text here',
        generationsRemaining: 1,
        isReplay: false,
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await publicApi.generateAiDraft('q_testCode123', mockRequestPayload);

      expect(result.status).toBe('generated');
      expect(result.draft).toBe('Polished draft text here');
      expect(result.generationsRemaining).toBe(1);
      expect(result.isReplay).toBe(false);
    });

    it('should return successful insufficient_context response DTO with null draft', async () => {
      const mockResponse = {
        status: 'insufficient_context' as const,
        draft: null,
        generationsRemaining: 3,
        isReplay: false,
      };

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await publicApi.generateAiDraft('q_testCode123', {
        clientDraftId: 'c1234567-89ab-4cde-8f01-23456789abcd',
        feedback: 'Too short',
        rating: 5,
        serviceIds: ['s1234567-89ab-4cde-8f01-23456789abcd'],
      });

      expect(result.status).toBe('insufficient_context');
      expect(result.draft).toBeNull();
      expect(result.generationsRemaining).toBe(3);
      expect(result.isReplay).toBe(false);
    });

    it('should throw PublicApiError with status and error code on error responses', async () => {
      const errorScenarios = [
        { status: 400, code: 'VALIDATION_ERROR', message: 'Feedback cannot exceed 500 characters' },
        { status: 401, code: 'INVALID_SESSION', message: 'Session has expired' },
        {
          status: 409,
          code: 'IDEMPOTENCY_KEY_REUSE_PAYLOAD_MISMATCH',
          message: 'Client draft ID was already submitted with different parameters',
        },
        { status: 429, code: 'QUOTA_EXCEEDED', message: 'Draft generation quota exceeded' },
        {
          status: 422,
          code: 'OUTPUT_GUARDRAIL_FAILED',
          message: 'The generated draft did not meet quality standards',
        },
        {
          status: 503,
          code: 'AI_PROVIDER_UNAVAILABLE',
          message: 'AI generation service is temporarily unavailable',
        },
        {
          status: 504,
          code: 'AI_PROVIDER_UNAVAILABLE',
          message: 'AI generation service timed out',
        },
        {
          status: 500,
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred',
        },
      ];

      for (const scenario of errorScenarios) {
        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: scenario.status,
          json: async () => ({
            error: {
              code: scenario.code,
              message: scenario.message,
            },
          }),
        } as Response);

        try {
          await publicApi.generateAiDraft('q_testCode123', mockRequestPayload);
          expect.fail(`Expected call to throw PublicApiError for ${scenario.code}`);
        } catch (err: any) {
          expect(err).toBeInstanceOf(PublicApiError);
          expect(err.statusCode).toBe(scenario.status);
          expect(err.code).toBe(scenario.code);
          expect(err.message).toBe(scenario.message);
        }
      }
    });

    it('should parse safe retryAfterSeconds from the error body and Retry-After header', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'retry-after' ? '34' : null),
        },
        json: async () => ({
          error: {
            code: 'AI_PROVIDER_UNAVAILABLE',
            message: 'AI generation service is temporarily unavailable. Please try again later.',
            retryAfterSeconds: 34,
          },
        }),
      } as Response);

      try {
        await publicApi.generateAiDraft('q_testCode123', mockRequestPayload);
        expect.fail('Expected PublicApiError for 503 provider unavailability');
      } catch (err: any) {
        expect(err).toBeInstanceOf(PublicApiError);
        expect(err.statusCode).toBe(503);
        expect(err.code).toBe('AI_PROVIDER_UNAVAILABLE');
        expect(err.retryAfterSeconds).toBe(34);
      }

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'retry-after' ? '45' : null),
        },
        json: async () => ({
          error: {
            code: 'AI_PROVIDER_UNAVAILABLE',
            message: 'AI generation service is temporarily unavailable. Please try again later.',
          },
        }),
      } as Response);

      try {
        await publicApi.generateAiDraft('q_testCode123', mockRequestPayload);
        expect.fail('Expected PublicApiError for 503 with header-only retry metadata');
      } catch (err: any) {
        expect(err).toBeInstanceOf(PublicApiError);
        expect(err.statusCode).toBe(503);
        expect(err.retryAfterSeconds).toBe(45);
      }
    });

    it('should ignore invalid retryAfterSeconds values from the error body and header', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'retry-after' ? '-5' : null),
        },
        json: async () => ({
          error: {
            code: 'AI_PROVIDER_UNAVAILABLE',
            message: 'AI generation service is temporarily unavailable. Please try again later.',
            retryAfterSeconds: 'not-a-number',
          },
        }),
      } as Response);

      try {
        await publicApi.generateAiDraft('q_testCode123', mockRequestPayload);
        expect.fail('Expected PublicApiError for 503 provider unavailability');
      } catch (err: any) {
        expect(err).toBeInstanceOf(PublicApiError);
        expect(err.statusCode).toBe(503);
        expect(err.retryAfterSeconds).toBeUndefined();
      }
    });

    it('should propagate network failures when fetch rejects', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(
        publicApi.generateAiDraft('q_testCode123', mockRequestPayload)
      ).rejects.toThrow('Failed to fetch');
    });
  });

  describe('cold-start retry behavior on resolvePublicCampaign', () => {
    it('should retry on 502/503/504 and succeed when server wakes up', async () => {
      const mockDTO = {
        tenant: { displayName: 'Cold Start Cafe', brandColor: '#2563EB' },
        location: {
          name: 'Main Cafe',
          address: '456 Wake Street',
          city: 'Bangalore',
          googleReviewUrl: 'https://g.page/r/coldstart/review',
        },
        services: [],
      };

      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        if (calls === 1) {
          return {
            ok: false,
            status: 502,
            json: async () => ({ error: { message: 'Bad Gateway' } }),
          } as Response;
        }
        if (calls === 2) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ error: { message: 'Service Unavailable' } }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => mockDTO,
        } as Response;
      });

      const progressEvents: any[] = [];
      const result = await publicApi.resolvePublicCampaign('q_coldStartTest', {
        retryDelays: [10, 10], // Fast test delays
        onProgress: (p) => progressEvents.push(p),
      });

      expect(calls).toBe(3);
      expect(result).toEqual(mockDTO);
      expect(progressEvents.length).toBe(2);
      expect(progressEvents[0].attempt).toBe(2);
      expect(progressEvents[0].isColdStart).toBe(true);
      expect(progressEvents[1].attempt).toBe(3);
    });

    it('should retry on network TypeError and succeed', async () => {
      const mockDTO = {
        tenant: { displayName: 'Network Cafe', brandColor: '#2563EB' },
        location: {
          name: 'Network Location',
          address: '101 Ping Way',
          city: 'Mumbai',
          googleReviewUrl: 'https://g.page/r/network/review',
        },
        services: [],
      };

      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        if (calls === 1) {
          throw new TypeError('Failed to fetch (Render cold boot)');
        }
        return {
          ok: true,
          json: async () => mockDTO,
        } as Response;
      });

      const result = await publicApi.resolvePublicCampaign('q_networkTest', {
        retryDelays: [10],
      });

      expect(calls).toBe(2);
      expect(result).toEqual(mockDTO);
    });

    it('should exhaust retries and throw PublicApiError when server remains unavailable', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => ({ error: { message: 'Bad Gateway' } }),
      } as Response);

      await expect(
        publicApi.resolvePublicCampaign('q_downServer', {
          retryDelays: [5, 5],
        })
      ).rejects.toThrow(PublicApiError);
    });

    it('should NOT retry on 400, 403, 404, or 429 errors', async () => {
      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { code: 'CAMPAIGN_NOT_FOUND', message: 'Not Found' } }),
        } as Response;
      });

      await expect(
        publicApi.resolvePublicCampaign('q_notFound', {
          retryDelays: [10, 10],
        })
      ).rejects.toThrow(PublicApiError);

      expect(calls).toBe(1); // Exact single call - no cold start retry
    });

    it('DEFAULT_COLD_START_DELAYS provides a bounded ~100-120s window with exponential backoff and capped delay', async () => {
      const { DEFAULT_COLD_START_DELAYS } = await import('./publicApi.js');
      const totalDelay = DEFAULT_COLD_START_DELAYS.reduce((sum, d) => sum + d, 0);

      expect(totalDelay).toBeGreaterThanOrEqual(100_000); // >= 100s
      expect(totalDelay).toBeLessThanOrEqual(120_000);    // <= 120s
      expect(DEFAULT_COLD_START_DELAYS.length).toBe(7);  // 7 intervals -> 8 total attempts
      expect(Math.max(...DEFAULT_COLD_START_DELAYS)).toBeLessThanOrEqual(25_000); // Capped maximum delay
    });

    it('should retry across consecutive 502/503/504 errors before succeeding on 4th attempt', async () => {
      const mockDTO = {
        tenant: { displayName: 'Cold Start Cafe', brandColor: '#2563EB' },
        location: {
          name: 'Main Cafe',
          address: '456 Wake Street',
          city: 'Bangalore',
          googleReviewUrl: 'https://g.page/r/coldstart/review',
        },
        services: [],
      };

      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls++;
        if (calls === 1) return { ok: false, status: 502, json: async () => ({}) } as Response;
        if (calls === 2) return { ok: false, status: 503, json: async () => ({}) } as Response;
        if (calls === 3) return { ok: false, status: 504, json: async () => ({}) } as Response;
        return { ok: true, json: async () => mockDTO } as Response;
      });

      const result = await publicApi.resolvePublicCampaign('q_consecutive', {
        retryDelays: [5, 5, 5],
      });

      expect(calls).toBe(4);
      expect(result).toEqual(mockDTO);
    });

    it('should abort cleanly when AbortSignal is cancelled during backoff', async () => {
      const controller = new AbortController();

      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return { ok: false, status: 502, json: async () => ({}) } as Response;
      });

      const promise = publicApi.resolvePublicCampaign('q_abortTest', {
        retryDelays: [1000],
        signal: controller.signal,
        onProgress: () => {
          controller.abort();
        },
      });

      await expect(promise).rejects.toThrow();
    });
  });
});
