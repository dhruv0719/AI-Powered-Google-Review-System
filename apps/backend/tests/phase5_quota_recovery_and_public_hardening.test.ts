import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { AuthConstants, CustomerSessionConstants, ErrorCodes } from '@review-system/shared';
import {
  ephemeralSessionDrafts,
  ephemeralSessions,
  privateFeedback,
  tenantAiQuotaReservations,
  tenantAiUsageMonthly,
} from '../src/drizzle/schema.js';
import { AiOrchestrator } from '../src/ai/ai_orchestrator.js';
import { MockAiProvider } from '../src/ai/adapters/mock_provider.js';
import { AiProvider } from '../src/ai/adapters/ai_provider.interface.js';
import {
  LeaseLostError,
  QuotaExceededError,
  recoverExpiredQuotaReservations,
  releaseTenantMonthlySlot,
  reserveTenantMonthlySlot,
  settleDraftGeneration,
} from '../src/ai/session_guard.js';
import { runCleanupNow } from '../src/jobs/cleanup.js';
import { getEnv, resetEnv } from '../src/config/env.js';
import { createTestApp, seedOperatorAndLogin, seedTenantWithAdminAccess, type TestDb } from './setup.js';

describe('Phase 5: Durable AI Quota Reservation Crash Recovery, Public QR Hardening & Disabled Private Feedback', () => {
  let app: FastifyInstance;
  let db: TestDb;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env.ENABLE_AI_ASSISTANT = 'true';
    delete process.env.ENABLE_PRIVATE_FEEDBACK_INGEST;
    resetEnv();
    const setup = await createTestApp({
      aiOrchestrator: new AiOrchestrator(new MockAiProvider()),
    });
    app = setup.app;
    db = setup.db;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnv();
  });

  async function onboardBusiness(quota: number, suffix: string) {
    const op = await seedOperatorAndLogin(app, db, {
      email: `p5-${suffix}@platform.test`,
      password: 'OperatorPassword123!',
    });

    const onboardRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants/onboard',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: {
        business: {
          displayName: `Biz ${suffix}`,
          brandColor: '#0F172A',
          aiMonthlyQuota: quota,
        },
        primaryLocation: {
          name: `Branch ${suffix}`,
          googleReviewUrl: `https://g.page/r/biz-${suffix}/review`,
        },
        services: [{ name: 'Full Service', displayOrder: 1 }],
        campaign: { name: `QR ${suffix}` },
      },
    });
    expect(onboardRes.statusCode).toBe(201);
    return { op, ...onboardRes.json() };
  }

  async function createAnonymousCustomerSession(code: string) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(res.statusCode).toBe(201);
    const cookie = res.cookies.find((c) => c.name === CustomerSessionConstants.COOKIE_NAME)!.value;
    return { cookie };
  }

  it('1. tracks active reservations separately from successful drafts and enforces cap on (drafts + active reservations)', async () => {
    const { tenant, primaryLocation, services, campaign } = await onboardBusiness(2, 'sep');
    const tenantId = tenant.id;
    const serviceId = services[0].id;
    const code = campaign.code;

    await createAnonymousCustomerSession(code);
    await createAnonymousCustomerSession(code);
    await createAnonymousCustomerSession(code);
    const sessionsList = await db
      .select()
      .from(ephemeralSessions)
      .where(eq(ephemeralSessions.tenantId, tenantId));
    expect(sessionsList).toHaveLength(3);

    // Hold 1 active reservation in-flight before settlement using barrier provider
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((r) => {
      releaseBarrier = r;
    });
    let enteredBarrier!: () => void;
    const entered = new Promise<void>((r) => {
      enteredBarrier = r;
    });

    let providerCalls = 0;
    const orchestrator = new AiOrchestrator({
      async generateDraft() {
        providerCalls += 1;
        enteredBarrier();
        await barrier;
        return {
          status: 'generated',
          draft: 'Thorough full service experience with responsive staff members.',
        };
      },
    });

    const p1 = orchestrator.generateDraft(db, sessionsList[0]!.id, {
      clientDraftId: crypto.randomUUID(),
      rating: 5,
      serviceIds: [serviceId],
      feedback: 'Thorough full service experience.',
    });

    await entered;

    // While #1 is still in flight: completed drafts MUST still be 0, active reservations MUST be 1
    const monthKey = new Date().toISOString().slice(0, 7);
    const [usageDuringFlight] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantId), eq(tenantAiUsageMonthly.monthKey, monthKey)));
    expect(usageDuringFlight!.draftsGenerated).toBe(0);

    const activeRowsDuringFlight = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(
        and(
          eq(tenantAiQuotaReservations.tenantId, tenantId),
          eq(tenantAiQuotaReservations.status, 'active')
        )
      );
    expect(activeRowsDuringFlight).toHaveLength(1);
    expect(activeRowsDuringFlight[0]!.monthKey).toBe(monthKey);
    expect(activeRowsDuringFlight[0]!.locationId).toBeUndefined();
    expect(primaryLocation.id).toBeDefined();

    // Create 1 manual active reservation directly to fill quota 2 (0 drafts + 2 active reservations)
    const manualRes = await reserveTenantMonthlySlot(db, tenantId, monthKey, {
      sessionId: sessionsList[1]!.id,
    });
    expect(manualRes.activeReservations).toBe(2);

    // 3rd caller MUST be rejected BEFORE provider invocation because 0 + 2 >= 2
    await expect(
      orchestrator.generateDraft(db, sessionsList[2]!.id, {
        clientDraftId: crypto.randomUUID(),
        rating: 5,
        serviceIds: [serviceId],
        feedback: 'Fast service turnaround.',
      })
    ).rejects.toBeInstanceOf(QuotaExceededError);
    expect(providerCalls).toBe(1);

    // Finish #1 -> consumes #1 reservation and increments drafts_generated to 1
    releaseBarrier();
    const res1 = await p1;
    expect(res1.status).toBe('generated');

    const [usageAfterSettle] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantId), eq(tenantAiUsageMonthly.monthKey, monthKey)));
    expect(usageAfterSettle!.draftsGenerated).toBe(1);

    const [consumedRow] = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(eq(tenantAiQuotaReservations.id, activeRowsDuringFlight[0]!.id));
    expect(consumedRow!.status).toBe('consumed');

    // Release manual reservation so quota frees up cleanly (1 + 0 < 2)
    const released = await releaseTenantMonthlySlot(db, tenantId, manualRes.reservationId);
    expect(released).toEqual({ released: true, monthKey });

    // Idempotent 2nd release returns false and never modifies drafts_generated
    const releasedAgain = await releaseTenantMonthlySlot(db, tenantId, manualRes.reservationId);
    expect(releasedAgain).toEqual({ released: false, monthKey: null });

    const [usageAfterRelease] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantId), eq(tenantAiUsageMonthly.monthKey, monthKey)));
    expect(usageAfterRelease!.draftsGenerated).toBe(1);
  });

  it('2. recovers expired abandoned reservations idempotently without double-release or cross-tenant side effects', async () => {
    // Tenant A (quota = 1) has a crashed/abandoned reservation that expires
    const opAndA = await onboardBusiness(1, 'recovA');
    const tenantAId = opAndA.tenant.id;
    const serviceAId = opAndA.services[0].id;
    await createAnonymousCustomerSession(opAndA.campaign.code);
    const [sessA] = await db
      .select()
      .from(ephemeralSessions)
      .where(eq(ephemeralSessions.tenantId, tenantAId));

    // Tenant B (quota = 1) created by the same sole operator holds a live unexpired reservation
    const tenantBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: opAndA.op.cookie },
      payload: {
        displayName: 'Biz B',
        aiMonthlyQuota: 1,
      },
    });
    expect(tenantBRes.statusCode).toBe(201);
    const tenantBId = tenantBRes.json().id;

    const monthKey = '2027-02';
    const crashedSlotA = await reserveTenantMonthlySlot(db, tenantAId, monthKey, {
      sessionId: sessA!.id,
    });
    const activeSlotB = await reserveTenantMonthlySlot(db, tenantBId, monthKey);

    // Simulate process crash leaving crashedSlotA expired past TTL while activeSlotB stays live
    await db.execute(sql`
      UPDATE tenant_ai_quota_reservations
      SET expires_at = clock_timestamp() - interval '10 seconds'
      WHERE id = ${crashedSlotA.reservationId};
    `);

    // Wrong tenant cannot release Tenant A's reservation
    const wrongTenantRelease = await releaseTenantMonthlySlot(
      db,
      tenantBId,
      crashedSlotA.reservationId
    );
    expect(wrongTenantRelease.released).toBe(false);

    // Idempotent recovery sweeps ONLY Tenant A's expired reservation and preserves monthKey
    const firstRecovery = await recoverExpiredQuotaReservations(db);
    expect(firstRecovery.recoveredCount).toBe(1);
    expect(firstRecovery.recoveredIds).toEqual([crashedSlotA.reservationId]);

    // Running cleanup job & second recovery pass MUST recover 0 (no double-release)
    const cleanupResult = await runCleanupNow(db);
    expect(cleanupResult.recoveredReservations).toBe(0);

    const secondRecovery = await recoverExpiredQuotaReservations(db);
    expect(secondRecovery.recoveredCount).toBe(0);

    // Verify Tenant A's crashed reservation is 'expired', monthKey preserved, drafts_generated still 0
    const [rowA] = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(eq(tenantAiQuotaReservations.id, crashedSlotA.reservationId));
    expect(rowA!.status).toBe('expired');
    expect(rowA!.monthKey).toBe(monthKey);

    const [usageA] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantAId), eq(tenantAiUsageMonthly.monthKey, monthKey)));
    expect(usageA!.draftsGenerated).toBe(0);

    // Tenant B's live active reservation MUST remain untouched and keep Tenant B capped at 1
    const [rowB] = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(eq(tenantAiQuotaReservations.id, activeSlotB.reservationId));
    expect(rowB!.status).toBe('active');
    await expect(reserveTenantMonthlySlot(db, tenantBId, monthKey)).rejects.toBeInstanceOf(
      QuotaExceededError
    );

    // If crashed worker wakes up late with crashedSlotA, settlement fails safely without incrementing drafts_generated
    await expect(
      settleDraftGeneration(db, {
        sessionId: sessA!.id,
        tenantId: tenantAId,
        locationId: opAndA.primaryLocation.id,
        campaignId: opAndA.campaign.id,
        lockToken: crypto.randomUUID(),
        expectedQuota: 3,
        reservationId: crashedSlotA.reservationId,
        reservedMonthKey: monthKey,
        clientDraftId: crypto.randomUUID(),
        payloadFingerprint: 'deadbeef',
        draftText: 'Late zombie draft.',
      })
    ).rejects.toBeInstanceOf(LeaseLostError);

    // Reclaimed quota allows new customer generation on Tenant A cleanly
    const mockOrchestrator = new AiOrchestrator(new MockAiProvider());
    const recoveredGen = await mockOrchestrator.generateDraft(
      db,
      sessA!.id,
      {
        clientDraftId: crypto.randomUUID(),
        rating: 5,
        serviceIds: [serviceAId],
        feedback: 'Very crisp work after recovery.',
      },
      { now: new Date('2027-02-15T12:00:00.000Z') }
    );
    expect(recoveredGen.status).toBe('generated');

    const [usageAAfter] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantAId), eq(tenantAiUsageMonthly.monthKey, monthKey)));
    expect(usageAAfter!.draftsGenerated).toBe(1);

    const settledDrafts = await db
      .select()
      .from(ephemeralSessionDrafts)
      .where(eq(ephemeralSessionDrafts.sessionId, sessA!.id));
    expect(settledDrafts).toHaveLength(1);
  });

  it('3. preserves captured UTC monthKey on failed provider calls across midnight boundaries without leaking or shifting months', async () => {
    const { tenant, services, campaign } = await onboardBusiness(1, 'utcboundary');
    const serviceId = services[0].id;
    await createAnonymousCustomerSession(campaign.code);
    const [sess] = await db
      .select()
      .from(ephemeralSessions)
      .where(eq(ephemeralSessions.tenantId, tenant.id));

    const boundaryDate = new Date('2027-03-31T23:59:59.900Z'); // monthKey = '2027-03'

    let shouldFail = true;
    const orchestrator = new AiOrchestrator({
      async generateDraft() {
        if (shouldFail) {
          throw new Error('Upstream Groq 502 error');
        }
        return {
          status: 'generated',
          draft: 'Polite staff and smooth turnaround experience.',
        };
      },
    });

    await expect(
      orchestrator.generateDraft(
        db,
        sess!.id,
        {
          clientDraftId: crypto.randomUUID(),
          rating: 5,
          serviceIds: [serviceId],
          feedback: 'Polite staff.',
        },
        { now: boundaryDate }
      )
    ).rejects.toThrow('Upstream Groq 502 error');

    const resRowsAfterFail = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(eq(tenantAiQuotaReservations.tenantId, tenant.id));
    expect(resRowsAfterFail).toHaveLength(1);
    expect(resRowsAfterFail[0]!.monthKey).toBe('2027-03');
    expect(resRowsAfterFail[0]!.status).toBe('released');

    // Retry settles cleanly into '2027-03'
    shouldFail = false;
    const retryRes = await orchestrator.generateDraft(
      db,
      sess!.id,
      {
        clientDraftId: crypto.randomUUID(),
        rating: 5,
        serviceIds: [serviceId],
        feedback: 'Polite staff.',
      },
      { now: boundaryDate }
    );
    expect(retryRes.status).toBe('generated');

    const [marchUsage] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenant.id), eq(tenantAiUsageMonthly.monthKey, '2027-03')));
    expect(marchUsage!.draftsGenerated).toBe(1);

    const [aprilUsage] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenant.id), eq(tenantAiUsageMonthly.monthKey, '2027-04')));
    expect(aprilUsage).toBeUndefined();
  });

  it('4. completes entire anonymous public QR customer journey independently of operator auth and rejects disabled private feedback while preserving historical read access', async () => {
    expect(getEnv().ENABLE_PRIVATE_FEEDBACK_INGEST).toBe(false);

    const { op, tenant, primaryLocation, services, campaign } = await onboardBusiness(200, 'pubflow');
    const code = campaign.code;
    const serviceId = services[0].id;

    // Seed a historical private feedback row directly so we can prove legacy data stays readable
    await db.insert(ephemeralSessions).values({
      id: '11111111-1111-4111-8111-111111111111',
      tenantId: tenant.id,
      locationId: primaryLocation.id,
      campaignId: campaign.id,
      tokenHash: 'hist-hash',
      issuedCode: code,
      expiresAt: new Date(Date.now() + 3600_000),
      feedbackSubmittedAt: new Date(),
    });
    await db.insert(privateFeedback).values({
      tenantId: tenant.id,
      locationId: primaryLocation.id,
      campaignId: campaign.id,
      sessionId: '11111111-1111-4111-8111-111111111111',
      rating: 2,
      feedbackText: 'Historical pre-phase1 feedback record.',
      consentGiven: true,
      status: 'new',
    });

    // Log out all operator sessions to guarantee public customer flow is 100% independent
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout-all',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });

    // Step 1: Anonymous QR resolution
    const qrRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/qr/${code}`,
    });
    expect(qrRes.statusCode).toBe(200);
    const qrData = qrRes.json();
    expect(qrData.tenant.displayName).toBe('Biz pubflow');
    expect(qrData.tenant.logoUrl).toBeUndefined();
    expect(qrData.location.googleReviewUrl).toBe('https://g.page/r/biz-pubflow/review');
    expect(qrData.services).toHaveLength(1);

    // Step 2: Anonymous session issuance
    const { cookie: custCookie } = await createAnonymousCustomerSession(code);

    // Step 3: Draft #1 with rating, service, and customer-written feedback
    const draft1Id = crypto.randomUUID();
    const draft1Feedback = 'Seat covers fit well and the installation was tidy.';
    const gen1 = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${code}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
      payload: {
        clientDraftId: draft1Id,
        rating: 5,
        serviceIds: [serviceId],
        feedback: draft1Feedback,
      },
    });
    expect(gen1.statusCode).toBe(200);
    expect(gen1.json().status).toBe('generated');
    expect(gen1.json().generationsRemaining).toBe(2);

    // Step 4: Regenerate with optional customer notes
    const gen2 = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${code}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
      payload: {
        clientDraftId: crypto.randomUUID(),
        rating: 4,
        serviceIds: [serviceId],
        feedback: 'Friendly team and punctual service delivery.',
      },
    });
    expect(gen2.statusCode).toBe(200);
    expect(gen2.json().status).toBe('generated');
    expect(gen2.json().generationsRemaining).toBe(1);

    // Step 5: Idempotency replay on draft1Id succeeds without touching quota
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${code}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
      payload: {
        clientDraftId: draft1Id,
        rating: 5,
        serviceIds: [serviceId],
        feedback: draft1Feedback,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().isReplay).toBe(true);
    expect(replay.json().generationsRemaining).toBe(1);

    // Step 6: Disabled private feedback submission is rejected (403 FEATURE_DISABLED)
    const fbPost = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${code}/feedback`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
      payload: {
        rating: 2,
        serviceIds: [serviceId],
        feedbackText: 'Should be rejected when ingest is disabled.',
        consentGiven: true,
        clientSubmissionId: crypto.randomUUID(),
      },
    });
    expect(fbPost.statusCode).toBe(403);
    expect(fbPost.json().error.code).toBe(ErrorCodes.FEATURE_DISABLED);

    // Re-authenticate operator and verify historical feedback remains readable
    const opLogin2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email: op.email, password: op.password },
    });
    expect(opLogin2.statusCode).toBe(200);
    const opCookie2 = opLogin2.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME)!.value;

    const fbListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenant.id}/feedback?status=all`,
      cookies: { [AuthConstants.COOKIE_NAME]: opCookie2 },
    });
    expect(fbListRes.statusCode).toBe(200);
    expect(fbListRes.json().feedback).toHaveLength(1);
    expect(fbListRes.json().feedback[0].feedbackText).toBe('Historical pre-phase1 feedback record.');
  });
});
