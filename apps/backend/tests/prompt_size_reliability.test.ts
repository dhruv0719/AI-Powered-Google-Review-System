import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import { createTestApp, seedTenantWithAdminAccess } from './setup.js';
import {
  AuthConstants,
  CreateServiceSchema,
  CustomerSessionConstants,
  DraftGenerationRequestSchema,
  ErrorCodes,
} from '@review-system/shared';
import {
  ephemeralSessions,
  locations,
  qrCampaigns,
  services,
  tenantAiQuotaReservations,
  tenantAiUsageMonthly,
} from '../src/drizzle/schema.js';
import { resetEnv } from '../src/config/env.js';
import { AiOrchestrator } from '../src/ai/ai_orchestrator.js';
import { MockAiProvider } from '../src/ai/adapters/mock_provider.js';
import { AiBudgetGuard } from '../src/ai/budget_guard.js';
import { PromptEngine } from '../src/ai/prompt_engine.js';
import { MAX_PROMPT_CHAR_LENGTH } from '../src/ai/types.js';

/**
 * Route-level regression tests for final serialized prompt size reliability.
 *
 * Every request in this suite goes through the real public draft route, real Zod request
 * validation, real orchestrator prompt construction, and real provider handoff (mocked
 * provider implementation) so prompt-size checks are exercised on the actual final
 * serialized prompt rather than an isolated string helper.
 */
describe('Prompt size reliability (final serialized prompt)', () => {
  let app: FastifyInstance;
  let db: any;
  let mockProvider: MockAiProvider;
  let budgetGuard: AiBudgetGuard;
  let lastPromptOptions: any = null;
  let providerCallCount = 0;
  const originalEnv = { ...process.env };

  const GOOD_DRAFT = 'I had a really good experience here and would happily visit again.';

  beforeEach(async () => {
    process.env.ENABLE_AI_ASSISTANT = 'true';
    resetEnv();

    lastPromptOptions = null;
    providerCallCount = 0;
    mockProvider = new MockAiProvider();
    mockProvider.setCustomDraftHandler((options) => {
      providerCallCount++;
      lastPromptOptions = options;
      return GOOD_DRAFT;
    });

    budgetGuard = new AiBudgetGuard({
      maxRequestsPerMinute: 1000,
      maxTokensPerMinute: 10_000_000,
      maxRequestsPerDay: 10_000,
      maxTokensPerDay: 100_000_000,
    });

    const testSetup = await createTestApp({
      aiOrchestrator: new AiOrchestrator(mockProvider, budgetGuard),
    });
    app = testSetup.app;
    db = testSetup.db;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnv();
  });

  interface ProfileSpec {
    displayName: string;
    businessCategory?: string | null;
    businessDescription?: string | null;
    brandVoice?: string;
    preferredLanguage?: string;
    customAiInstructions?: string | null;
    restrictedClaims?: string | null;
    locationName: string;
    serviceNames: string[];
    feedback: string;
    rating?: number;
  }

  function maxLengthServiceNames(): string[] {
    return Array.from(
      { length: 20 },
      (_, index) => `${'S'.repeat(97)}${String(index).padStart(3, '0')}`
    );
  }

  function makeFeedback(length = 500): string {
    const phrase = 'The team was careful with every detail and explained each step clearly. ';
    const repeated = phrase.repeat(Math.ceil(length / phrase.length) + 1);
    return `${repeated.slice(0, length - 1)}.`;
  }

  function makeControlFeedback(length = 500): string {
    return Array.from({ length }, (_, index) => String.fromCharCode(1 + (index % 7))).join('');
  }

  async function patchTenant(tenantId: string, cookie: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${tenantId}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload,
    });
  }

  async function createFixture(spec: ProfileSpec) {
    const seeded = await seedTenantWithAdminAccess(app, db, {
      email: `prompt_size_${crypto.randomUUID().slice(0, 8)}@test.com`,
      businessName: spec.displayName,
      slug: `prompt-size-${crypto.randomUUID().slice(0, 12)}`,
    });

    const profilePayload: Record<string, unknown> = {};
    if (spec.businessCategory !== undefined) {
      profilePayload.businessCategory = spec.businessCategory;
    }
    if (spec.businessDescription !== undefined) {
      profilePayload.businessDescription = spec.businessDescription;
    }
    if (spec.brandVoice !== undefined) profilePayload.brandVoice = spec.brandVoice;
    if (spec.preferredLanguage !== undefined) {
      profilePayload.preferredLanguage = spec.preferredLanguage;
    }
    if (spec.customAiInstructions !== undefined) {
      profilePayload.customAiInstructions = spec.customAiInstructions;
    }
    if (spec.restrictedClaims !== undefined) {
      profilePayload.restrictedClaims = spec.restrictedClaims;
    }

    if (Object.keys(profilePayload).length > 0) {
      const patchRes = await patchTenant(seeded.tenantId, seeded.cookie, profilePayload);
      expect(patchRes.statusCode).toBe(200);
    }

    const [location] = await db
      .insert(locations)
      .values({
        tenantId: seeded.tenantId,
        name: spec.locationName,
        address: '1 Prompt Test Street',
        googleReviewUrl: 'https://g.page/r/prompt-size-test/review',
        isActive: true,
        isPrimary: true,
      })
      .returning();

    for (const name of spec.serviceNames) {
      expect(CreateServiceSchema.safeParse({ name }).success, `service name schema-valid: ${name.slice(0, 20)}`).toBe(true);
    }

    const createdServices = await db
      .insert(services)
      .values(
        spec.serviceNames.map((name, index) => ({
          tenantId: seeded.tenantId,
          locationId: location.id,
          name,
          displayOrder: index,
          isActive: true,
        }))
      )
      .returning();

    const [campaign] = await db
      .insert(qrCampaigns)
      .values({
        tenantId: seeded.tenantId,
        locationId: location.id,
        name: `Prompt Size ${crypto.randomUUID().slice(0, 6)}`,
        code: `q_${crypto.randomBytes(16).toString('base64url')}`,
        status: 'active',
      })
      .returning();

    const sessionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${campaign.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(sessionRes.statusCode).toBe(201);
    const sessionCookie = sessionRes.cookies.find(
      (c) => c.name === CustomerSessionConstants.COOKIE_NAME
    )!.value;

    return {
      tenantId: seeded.tenantId as string,
      locationId: location.id as string,
      campaignCode: campaign.code as string,
      serviceIds: createdServices.map((s: any) => s.id) as string[],
      sessionCookie,
      spec,
    };
  }

  function extractPrompt(options: any) {
    expect(options).toBeTruthy();
    const system = options.promptMessages.find((m: any) => m.role === 'system').content as string;
    const user = options.promptMessages.find((m: any) => m.role === 'user').content as string;
    const jsonStart = user.indexOf('{');
    expect(jsonStart).toBeGreaterThanOrEqual(0);
    return { system, user, payload: JSON.parse(user.slice(jsonStart)) };
  }

  async function generateDraft(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    overrides: Record<string, unknown> = {}
  ) {
    lastPromptOptions = null;
    const payload = {
      clientDraftId: crypto.randomUUID(),
      feedback: fixture.spec.feedback,
      rating: fixture.spec.rating ?? 5,
      serviceIds: fixture.serviceIds,
      ...overrides,
    };

    // Every test request here is schema-valid; rejection must come from the final prompt
    // size guard, not from transport validation.
    expect(DraftGenerationRequestSchema.safeParse(payload).success).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${fixture.campaignCode}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: fixture.sessionCookie },
      payload,
    });
    return { res, prompt: lastPromptOptions ? extractPrompt(lastPromptOptions) : null };
  }

  async function getSessionAndReservations(
    fixture: Awaited<ReturnType<typeof createFixture>>
  ) {
    const [sessionRow] = await db
      .select()
      .from(ephemeralSessions)
      .where(eq(ephemeralSessions.issuedCode, fixture.campaignCode));
    const reservations = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(eq(tenantAiQuotaReservations.sessionId, sessionRow.id));
    const monthlyUsage = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(eq(tenantAiUsageMonthly.tenantId, fixture.tenantId));
    return { sessionRow, reservations, monthlyUsage };
  }

  async function expectRejectedBeforeResources(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    res: any,
    expectedProviderCallCount: number
  ) {
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(res.json().error.message).toContain(`maximum ${MAX_PROMPT_CHAR_LENGTH} characters`);
    expect(providerCallCount).toBe(expectedProviderCallCount);

    const { sessionRow, reservations, monthlyUsage } = await getSessionAndReservations(fixture);
    expect(sessionRow.generationsRemaining).toBe(3);
    expect(sessionRow.generationLockToken).toBeNull();
    expect(sessionRow.generationLockUntil).toBeNull();
    expect(reservations).toHaveLength(0);
    // Session creation records sessions_created, but prompt rejection must leave all AI
    // usage/quota counters at their baseline (no draft consumed or reservation attempted).
    expect(monthlyUsage).toHaveLength(1);
    expect(monthlyUsage[0].draftsGenerated).toBe(0);
    expect(monthlyUsage[0].insufficientContextCount).toBe(0);
    expect(monthlyUsage[0].guardrailRejectedCount).toBe(0);
    expect(monthlyUsage[0].quotaBlockedCount).toBe(0);

    expect(budgetGuard.getActiveRequests()).toBe(0);
  }

  it('accepts maximum-length business profile fields and 20 maximum-length services with a normal prompt under the ceiling', async () => {
    const feedback = makeFeedback(500);
    const fixture = await createFixture({
      displayName: 'B'.repeat(150),
      businessCategory: 'C'.repeat(80),
      businessDescription: 'D'.repeat(500),
      brandVoice: 'friendly_professional',
      preferredLanguage: 'en',
      customAiInstructions: 'I'.repeat(1000),
      restrictedClaims: 'R'.repeat(1000),
      locationName: 'L'.repeat(150),
      serviceNames: maxLengthServiceNames(),
      feedback,
    });

    const { res, prompt } = await generateDraft(fixture);

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('generated');
    expect(prompt).toBeTruthy();
    expect(prompt!.system.length + prompt!.user.length).toBe(15_356);
    expect(prompt!.system.length + prompt!.user.length).toBeLessThanOrEqual(
      MAX_PROMPT_CHAR_LENGTH
    );
    expect(prompt!.payload.business_name).toHaveLength(150);
    expect(prompt!.payload.business_category).toHaveLength(80);
    expect(prompt!.payload.business_description).toHaveLength(500);
    expect(prompt!.payload.location_name).toHaveLength(150);
    expect(prompt!.payload.custom_instructions).toHaveLength(1000);
    expect(prompt!.payload.restricted_claims).toHaveLength(1000);
    expect(prompt!.payload.customer_feedback).toBe(feedback);
    expect(prompt!.payload.selected_services).toHaveLength(20);
    prompt!.payload.selected_services.forEach((name: string) => expect(name).toHaveLength(100));

    expect(providerCallCount).toBe(1);
    const { sessionRow, reservations } = await getSessionAndReservations(fixture);
    expect(sessionRow.generationsRemaining).toBe(2);
    expect(sessionRow.generationLockToken).toBeNull();
    expect(reservations).toHaveLength(1);
    expect(budgetGuard.getDailyUsage().requests).toBe(1);
    expect(budgetGuard.getActiveRequests()).toBe(0);
  });

  it('rejects JSON-escaped control-character feedback containing customer text that pushes the final prompt over the limit before any reservation', async () => {
    const controlFeedback = `${makeControlFeedback(499)}A`;
    expect(controlFeedback.length).toBe(500);
    expect(JSON.stringify(controlFeedback).length).toBe(2997);

    const fixture = await createFixture({
      displayName: 'B'.repeat(150),
      businessCategory: 'C'.repeat(80),
      businessDescription: 'D'.repeat(500),
      brandVoice: 'friendly_professional',
      preferredLanguage: 'en',
      customAiInstructions: 'I'.repeat(1000),
      restrictedClaims: 'R'.repeat(1000),
      locationName: 'L'.repeat(150),
      serviceNames: maxLengthServiceNames(),
      feedback: controlFeedback,
    });

    const expectedPrompt = PromptEngine.buildPromptMessages({
      rating: 5,
      ratingLabel: 'Excellent',
      sentiment: 'Very positive',
      services: maxLengthServiceNames(),
      customerFeedback: controlFeedback,
      businessName: 'B'.repeat(150),
      businessCategory: 'C'.repeat(80),
      businessDescription: 'D'.repeat(500),
      locationName: 'L'.repeat(150),
      brandVoice: 'friendly_professional',
      customInstructions: 'I'.repeat(1000),
      restrictedClaims: 'R'.repeat(1000),
      language: 'en',
    });
    expect(PromptEngine.getPromptCharacterCount(expectedPrompt)).toBe(17_851);
    expect(PromptEngine.isPromptSizeWithinLimit(expectedPrompt)).toBe(false);

    const { res, prompt } = await generateDraft(fixture);

    expect(prompt).toBeNull();
    await expectRejectedBeforeResources(fixture, res, 0);
    expect(budgetGuard.getDailyUsage()).toEqual({ requests: 0, tokens: 0 });
  });

  it('rejects combined worst-case profile and service inputs with quotes/backslashes before any reservation', async () => {
    const serviceNames = Array.from({ length: 20 }, () => '"'.repeat(100));
    expect(CreateServiceSchema.safeParse({ name: serviceNames[0] }).success).toBe(true);

    const fixture = await createFixture({
      displayName: '"'.repeat(150),
      businessCategory: '"'.repeat(80),
      businessDescription: '\\'.repeat(500),
      brandVoice: 'friendly_professional',
      preferredLanguage: 'en',
      customAiInstructions: '"'.repeat(1000),
      restrictedClaims: '\\'.repeat(1000),
      locationName: '"'.repeat(150),
      serviceNames,
      feedback: makeFeedback(500),
    });

    const expectedPrompt = PromptEngine.buildPromptMessages({
      rating: 5,
      ratingLabel: 'Excellent',
      sentiment: 'Very positive',
      services: serviceNames,
      customerFeedback: makeFeedback(500),
      businessName: '"'.repeat(150),
      businessCategory: '"'.repeat(80),
      businessDescription: '\\'.repeat(500),
      locationName: '"'.repeat(150),
      brandVoice: 'friendly_professional',
      customInstructions: '"'.repeat(1000),
      restrictedClaims: '\\'.repeat(1000),
      language: 'en',
    });
    expect(PromptEngine.getPromptCharacterCount(expectedPrompt)).toBe(20_236);
    expect(PromptEngine.isPromptSizeWithinLimit(expectedPrompt)).toBe(false);

    const { res, prompt } = await generateDraft(fixture);

    expect(prompt).toBeNull();
    await expectRejectedBeforeResources(fixture, res, 0);
    expect(budgetGuard.getDailyUsage()).toEqual({ requests: 0, tokens: 0 });
  });

  it('counts supplementary Unicode characters in the final prompt and rejects schema-valid emoji-max profile fields before reservations', async () => {
    const emojiCategory = '😀'.repeat(80);
    const emojiDescription = '😀'.repeat(500);
    const emojiInstructions = '😀'.repeat(1000);
    const emojiClaims = '😀'.repeat(1000);

    const fixture = await createFixture({
      displayName: 'B'.repeat(150),
      businessCategory: emojiCategory,
      businessDescription: emojiDescription,
      brandVoice: 'friendly_professional',
      preferredLanguage: 'en',
      customAiInstructions: emojiInstructions,
      restrictedClaims: emojiClaims,
      locationName: 'L'.repeat(150),
      serviceNames: maxLengthServiceNames(),
      feedback: makeFeedback(500),
    });

    const expectedPrompt = PromptEngine.buildPromptMessages({
      rating: 5,
      ratingLabel: 'Excellent',
      sentiment: 'Very positive',
      services: maxLengthServiceNames(),
      customerFeedback: makeFeedback(500),
      businessName: 'B'.repeat(150),
      businessCategory: emojiCategory,
      businessDescription: emojiDescription,
      locationName: 'L'.repeat(150),
      brandVoice: 'friendly_professional',
      customInstructions: emojiInstructions,
      restrictedClaims: emojiClaims,
      language: 'en',
    });
    expect(Array.from(emojiCategory)).toHaveLength(80);
    expect(PromptEngine.getPromptCharacterCount(expectedPrompt)).toBe(17_936);
    expect(PromptEngine.isPromptSizeWithinLimit(expectedPrompt)).toBe(false);

    const { res, prompt } = await generateDraft(fixture);

    expect(prompt).toBeNull();
    await expectRejectedBeforeResources(fixture, res, 0);
    expect(budgetGuard.getDailyUsage()).toEqual({ requests: 0, tokens: 0 });
  });

  it('accepts a final prompt exactly at 16,000 characters and rejects one character over before any lease, quota, or budget consumption', async () => {
    const sharedSpec = {
      displayName: 'N'.repeat(150),
      businessCategory: '"'.repeat(80),
      businessDescription: '"'.repeat(500),
      brandVoice: 'friendly_professional' as const,
      preferredLanguage: 'en',
      restrictedClaims: 'R'.repeat(1000),
      locationName: 'L'.repeat(150),
      serviceNames: maxLengthServiceNames(),
      feedback: makeFeedback(500),
    };

    const exactFixture = await createFixture({
      ...sharedSpec,
      customAiInstructions: `${'"'.repeat(199)}${'I'.repeat(666)}`,
    });

    const exactExpected = PromptEngine.buildPromptMessages({
      rating: 5,
      ratingLabel: 'Excellent',
      sentiment: 'Very positive',
      services: sharedSpec.serviceNames,
      customerFeedback: sharedSpec.feedback,
      businessName: sharedSpec.displayName,
      businessCategory: sharedSpec.businessCategory,
      businessDescription: sharedSpec.businessDescription,
      locationName: sharedSpec.locationName,
      brandVoice: sharedSpec.brandVoice,
      customInstructions: exactFixture.spec.customAiInstructions,
      restrictedClaims: sharedSpec.restrictedClaims,
      language: 'en',
    });
    expect(PromptEngine.getPromptCharacterCount(exactExpected)).toBe(16_000);
    expect(PromptEngine.isPromptSizeWithinLimit(exactExpected)).toBe(true);

    const exact = await generateDraft(exactFixture);
    expect(exact.res.statusCode).toBe(200);
    expect(exact.prompt).toBeTruthy();
    expect(exact.prompt!.system.length + exact.prompt!.user.length).toBe(
      MAX_PROMPT_CHAR_LENGTH
    );
    expect(providerCallCount).toBe(1);
    expect(budgetGuard.getDailyUsage().requests).toBe(1);
    expect(budgetGuard.getActiveRequests()).toBe(0);

    const exactState = await getSessionAndReservations(exactFixture);
    expect(exactState.sessionRow.generationsRemaining).toBe(2);
    expect(exactState.sessionRow.generationLockToken).toBeNull();
    expect(exactState.reservations).toHaveLength(1);
    expect(exactState.monthlyUsage).toHaveLength(1);
    expect(exactState.monthlyUsage[0].draftsGenerated).toBe(1);

    const budgetBeforeRejected = budgetGuard.getDailyUsage();
    const providerCallsBeforeRejected = providerCallCount;

    const overFixture = await createFixture({
      ...sharedSpec,
      customAiInstructions: `${'"'.repeat(200)}${'I'.repeat(665)}`,
    });

    const overExpected = PromptEngine.buildPromptMessages({
      rating: 5,
      ratingLabel: 'Excellent',
      sentiment: 'Very positive',
      services: sharedSpec.serviceNames,
      customerFeedback: sharedSpec.feedback,
      businessName: sharedSpec.displayName,
      businessCategory: sharedSpec.businessCategory,
      businessDescription: sharedSpec.businessDescription,
      locationName: sharedSpec.locationName,
      brandVoice: sharedSpec.brandVoice,
      customInstructions: overFixture.spec.customAiInstructions,
      restrictedClaims: sharedSpec.restrictedClaims,
      language: 'en',
    });
    expect(PromptEngine.getPromptCharacterCount(overExpected)).toBe(16_001);
    expect(PromptEngine.isPromptSizeWithinLimit(overExpected)).toBe(false);

    const over = await generateDraft(overFixture);
    expect(over.prompt).toBeNull();
    await expectRejectedBeforeResources(overFixture, over.res, providerCallsBeforeRejected);
    expect(budgetGuard.getDailyUsage()).toEqual(budgetBeforeRejected);
  });

  it('keeps normal-sized prompts with quotes, backslashes, Unicode, and emoji working through the real request path', async () => {
    const feedback =
      'The owner said "welcome" and the Wi-Fi password used a backslash \\, but the café vibe 😀 was lovely.';
    const fixture = await createFixture({
      displayName: 'Café "Quotes" & Chai',
      businessCategory: 'Café ☕',
      businessDescription: 'We serve "filter" coffee & chai with a smile.',
      brandVoice: 'friendly',
      preferredLanguage: 'hi-latn',
      customAiInstructions: 'Keep quotes like "friendly" and tone natural.',
      restrictedClaims: 'free gift',
      locationName: 'Main Café Branch',
      serviceNames: ['Coffee "Special"', 'Chai & Snacks'],
      feedback,
    });

    const { res, prompt } = await generateDraft(fixture);

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('generated');
    expect(prompt).toBeTruthy();
    expect(prompt!.system.length + prompt!.user.length).toBeLessThanOrEqual(
      MAX_PROMPT_CHAR_LENGTH
    );
    expect(prompt!.payload.business_category).toBe('Café ☕');
    expect(prompt!.payload.business_description).toBe('We serve "filter" coffee & chai with a smile.');
    expect(prompt!.payload.custom_instructions).toBe(
      'Keep quotes like "friendly" and tone natural.'
    );
    expect(prompt!.payload.restricted_claims).toBe('free gift');
    expect(prompt!.payload.preferred_language).toBe('hi-latn');
    expect(prompt!.payload.customer_feedback).toBe(feedback);
    expect(prompt!.payload.selected_services).toEqual(['Coffee "Special"', 'Chai & Snacks']);
    expect(providerCallCount).toBe(1);
    expect(budgetGuard.getDailyUsage().requests).toBe(1);
    expect(budgetGuard.getActiveRequests()).toBe(0);
  });
});
