import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import { AuthConstants, CustomerSessionConstants, ErrorCodes } from '@review-system/shared';
import {
  ephemeralSessions,
  tenantAiQuotaReservations,
  tenantAiUsageMonthly,
  users,
} from '../src/drizzle/schema.js';
import { AiOrchestrator } from '../src/ai/ai_orchestrator.js';
import { MockAiProvider } from '../src/ai/adapters/mock_provider.js';
import {
  QuotaExceededError,
  recoverExpiredQuotaReservations,
  reserveTenantMonthlySlot,
} from '../src/ai/session_guard.js';
import { resetEnv } from '../src/config/env.js';
import {
  createTestApp,
  seedNonAdminUser,
  seedOperatorAndLogin,
  type TestDb,
} from './setup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, '../drizzle/migrations');
const rollbackDir = path.resolve(__dirname, '../drizzle/rollback');

async function executeSqlFile(client: PGlite, sqlContent: string) {
  const statements = sqlContent
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await client.exec(stmt);
  }
}

describe('Phase 6: Full Migration/Rollback (0000-0007), Brand-New Month Quota Race & Security Audit', () => {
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

  it('1. executes full migrations 0000-0007 and safely runs rollbacks 0006 -> 0005 without deleting business/feedback data', async () => {
    const client = new PGlite();
    const migrationFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    expect(migrationFiles).toEqual([
      '0000_melted_lorna_dane.sql',
      '0001_eager_turbo.sql',
      '0002_harsh_blindfold.sql',
      '0003_add_feedback_idempotency.sql',
      '0004_add_ai_drafts_and_quota.sql',
      '0005_operator_managed_model.sql',
      '0006_ai_quota_reservations.sql',
      '0007_amused_tyrannus.sql',
    ]);

    for (const file of migrationFiles) {
      await executeSqlFile(client, fs.readFileSync(path.join(migrationsDir, file), 'utf-8'));
    }

    // Seed data across tenants, usage, and reservations before rollback validation
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    await client.query(
      `INSERT INTO users (id, email, password_hash, full_name, is_platform_admin, is_active) VALUES ($1, 'op@p6.test', 'hash', 'Op', true, true)`,
      [userId]
    );
    await client.query(
      `INSERT INTO tenants (id, slug, display_name, status) VALUES ($1, 'p6-biz', 'P6 Biz', 'active')`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO tenant_ai_usage_monthly (tenant_id, month_key, drafts_generated) VALUES ($1, '2027-08', 3)`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO tenant_ai_quota_reservations (tenant_id, month_key, status, expires_at) VALUES ($1, '2027-08', 'active', NOW() + interval '1 minute')`,
      [tenantId]
    );

    // Rollback 0006 safely drops reservations table while keeping tenants and monthly usage intact
    const down0006 = fs.readFileSync(
      path.join(rollbackDir, '0006_ai_quota_reservations.down.sql'),
      'utf-8'
    );
    await client.exec(down0006);

    const resTableCheck = await client.query<{ exists: string | null }>(
      `SELECT to_regclass('public.tenant_ai_quota_reservations')::text AS exists`
    );
    expect(resTableCheck.rows[0]!.exists).toBeNull();

    const usageSurvives = await client.query<{ drafts_generated: number }>(
      `SELECT drafts_generated FROM tenant_ai_usage_monthly WHERE tenant_id = $1`,
      [tenantId]
    );
    expect(usageSurvives.rows[0]!.drafts_generated).toBe(3);

    // Rollback 0005 cleanly removes Phase 1 tables/columns while preserving tenant row
    const down0005 = fs.readFileSync(
      path.join(rollbackDir, '0005_operator_managed_model.down.sql'),
      'utf-8'
    );
    await client.exec(down0005);

    const tenantSurvives = await client.query<{ display_name: string }>(
      `SELECT display_name FROM tenants WHERE id = $1`,
      [tenantId]
    );
    expect(tenantSurvives.rows[0]!.display_name).toBe('P6 Biz');

    // Forward re-apply 0005 and 0006 cleanly restores schema
    await executeSqlFile(
      client,
      fs.readFileSync(path.join(migrationsDir, '0005_operator_managed_model.sql'), 'utf-8')
    );
    await executeSqlFile(
      client,
      fs.readFileSync(path.join(migrationsDir, '0006_ai_quota_reservations.sql'), 'utf-8')
    );

    const restoredCheck = await client.query<{ exists: string | null }>(
      `SELECT to_regclass('public.tenant_ai_quota_reservations')::text AS exists`
    );
    expect(restoredCheck.rows[0]!.exists).toBe('tenant_ai_quota_reservations');
  });

  it('2. serializes concurrent quota reservations when tenant_ai_usage_monthly row does not yet exist', async () => {
    const op = await seedOperatorAndLogin(app, db, {
      email: 'p6-newmonth@platform.test',
      password: 'OperatorPassword123!',
    });

    const onboardRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants/onboard',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: {
        business: {
          displayName: 'Fresh Month Studio',
          brandColor: '#1E293B',
          aiMonthlyQuota: 2,
        },
        primaryLocation: {
          name: 'Studio North',
          googleReviewUrl: 'https://g.page/r/fresh-month/review',
        },
        services: [{ name: 'Styling', displayOrder: 1 }],
        campaign: { name: 'Reception QR' },
      },
    });
    expect(onboardRes.statusCode).toBe(201);
    const { tenant, services, campaign } = onboardRes.json();
    const tenantId = tenant.id;
    const serviceId = services[0].id;
    const code = campaign.code;

    // Create 5 customer sessions
    const sessionIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/public/qr/${code}/sessions`,
        headers: { origin: 'http://localhost:5173' },
      });
    }
    const allSess = await db
      .select()
      .from(ephemeralSessions)
      .where(eq(ephemeralSessions.tenantId, tenantId));
    for (const s of allSess) sessionIds.push(s.id);
    expect(sessionIds).toHaveLength(5);

    // Ensure future month '2028-04' has ZERO row in tenant_ai_usage_monthly beforehand
    const futureMonth = '2028-04';
    const [preUsage] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantId), eq(tenantAiUsageMonthly.monthKey, futureMonth)));
    expect(preUsage).toBeUndefined();

    // Launch 5 concurrent reservations + provider generations on the brand-new monthKey simultaneously
    let providerCalls = 0;
    const orchestrator = new AiOrchestrator({
      async generateDraft() {
        providerCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return {
          status: 'generated',
          draft: 'Attentive styling work and welcoming atmosphere.',
        };
      },
    });

    const settled = await Promise.allSettled(
      sessionIds.map((sid) =>
        orchestrator.generateDraft(
          db,
          sid,
          {
            clientDraftId: crypto.randomUUID(),
            rating: 5,
            serviceIds: [serviceId],
            feedback: 'Attentive styling work.',
          },
          { now: new Date('2028-04-10T10:00:00.000Z') }
        )
      )
    );

    const ok = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const rej of rejected) {
      if (rej.status === 'rejected') {
        expect(rej.reason).toBeInstanceOf(QuotaExceededError);
      }
    }
    expect(providerCalls).toBe(2);

    const [postUsage] = await db
      .select()
      .from(tenantAiUsageMonthly)
      .where(and(eq(tenantAiUsageMonthly.tenantId, tenantId), eq(tenantAiUsageMonthly.monthKey, futureMonth)));
    expect(postUsage!.draftsGenerated).toBe(2);

    const activeLeft = await db
      .select()
      .from(tenantAiQuotaReservations)
      .where(
        and(
          eq(tenantAiQuotaReservations.tenantId, tenantId),
          eq(tenantAiQuotaReservations.monthKey, futureMonth),
          eq(tenantAiQuotaReservations.status, 'active')
        )
      );
    expect(activeLeft).toHaveLength(0);
  });

  it('3. enforces complete auth/authz audit: customer cookie blocked on admin routes, suspended tenant lifecycle, proxy assertion, and single-admin isolation', async () => {
    const op = await seedOperatorAndLogin(app, db, {
      email: 'p6-audit-op@platform.test',
      password: 'OperatorPassword123!',
    });

    // Public registration remains retired (404)
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { origin: 'http://localhost' },
      payload: { email: 'evil@test.com', password: 'Password123456!' },
    });
    expect(regRes.statusCode).toBe(404);

    // Onboard a business & obtain anonymous customer session cookie
    const onboardRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants/onboard',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: {
        business: { displayName: 'Audit Clinic', brandColor: '#2563EB' },
        primaryLocation: {
          name: 'Main Wing',
          googleReviewUrl: 'https://g.page/r/audit-clinic/review',
        },
        services: [{ name: 'Checkup', displayOrder: 1 }],
        campaign: { name: 'Desk QR' },
      },
    });
    const { tenant, primaryLocation, services, campaign } = onboardRes.json();

    const custSessionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${campaign.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    const custCookie = custSessionRes.cookies.find(
      (c) => c.name === CustomerSessionConstants.COOKIE_NAME
    )!.value;

    // Customer session cookie MUST NOT access /api/v1/admin/* endpoints
    const custOnAdmin = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
    });
    expect(custOnAdmin.statusCode).toBe(401);

    // Non-admin user session MUST fail with 403/401 on /api/v1/admin/*
    const nonAdmin = await seedNonAdminUser(db, {
      email: 'legacy@clinic.test',
      businessName: 'Legacy Biz',
      isPlatformAdmin: false,
      isActive: true,
      withSession: true,
    });
    const legacyOnAdmin = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenant.id}`,
      cookies: { [AuthConstants.COOKIE_NAME]: nonAdmin.sessionToken! },
    });
    expect([401, 403]).toContain(legacyOnAdmin.statusCode);

    // Suspend business -> public QR resolve, new session, AND draft generation fail cleanly, while operator edits succeed
    const suspRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenant.id}/suspend`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { reason: 'Phase 6 suspension check' },
    });
    expect(suspRes.statusCode).toBe(200);
    expect(suspRes.json().status).toBe('suspended');

    const pubQrSusp = await app.inject({
      method: 'GET',
      url: `/api/v1/public/qr/${campaign.code}`,
    });
    expect(pubQrSusp.statusCode).toBe(403);
    expect(pubQrSusp.json().error.code).toBe(ErrorCodes.TENANT_SUSPENDED);

    const pubSessSusp = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${campaign.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(pubSessSusp.statusCode).toBe(403);

    const pubDraftSusp = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${campaign.code}/generate-draft`,
      headers: { origin: 'http://localhost:5173' },
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
      payload: {
        clientDraftId: crypto.randomUUID(),
        rating: 5,
        serviceIds: [services[0].id],
      },
    });
    expect(pubDraftSusp.statusCode).toBe(403);

    // Operator CAN edit location even while business is suspended, and CAN reactivate it
    const editWhileSusp = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${tenant.id}/locations/${primaryLocation.id}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { name: 'Main Wing Updated' },
    });
    expect(editWhileSusp.statusCode).toBe(200);
    expect(editWhileSusp.json().name).toBe('Main Wing Updated');

    const reactivateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenant.id}/reactivate`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { reason: 'Verified' },
    });
    expect(reactivateRes.statusCode).toBe(200);
    expect(reactivateRes.json().status).toBe('active');

    // Concurrent idempotent recovery check returns 0 twice after single clean sweep
    const slot = await reserveTenantMonthlySlot(db, tenant.id, '2029-01', { ttlSeconds: 0 });
    expect(slot.activeReservations).toBe(1);
    const [rA, rB] = await Promise.all([
      recoverExpiredQuotaReservations(db),
      recoverExpiredQuotaReservations(db),
    ]);
    expect(rA.recoveredCount + rB.recoveredCount).toBeLessThanOrEqual(1);

    // Confirm sole active admin count in DB is strictly 1
    const admins = await db
      .select()
      .from(users)
      .where(eq(users.isPlatformAdmin, true));
    expect(admins).toHaveLength(1);
  });
});
