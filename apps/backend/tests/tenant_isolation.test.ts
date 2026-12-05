import { describe, it, expect, beforeEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import crypto from 'crypto';
import { AuthConstants, CustomerSessionConstants, ErrorCodes, Roles } from '@review-system/shared';
import {
  sessions,
  subscriptions,
  tenantMemberships,
  tenants,
  users,
} from '../src/drizzle/schema.js';
import { verifyTenantOwner } from '../src/utils/tenant_auth.js';
import {
  createTestApp,
  seedNonAdminUser,
  seedOperatorAndLogin,
  type TestDb,
} from './setup.js';

describe('Operator Authorization & Multi-Tenant Resource Isolation Tests', () => {
  let app: FastifyInstance;
  let db: TestDb;

  beforeEach(async () => {
    const testSetup = await createTestApp();
    app = testSetup.app;
    db = testSetup.db;
  });

  it('1. allows operator to manage multiple tenants without requiring tenant_memberships rows', async () => {
    const op = await seedOperatorAndLogin(app, db, {
      email: 'solo-op@test.com',
      password: 'OperatorPassword123!',
    });

    const t1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { displayName: 'Tenant Alpha' },
    });
    expect(t1Res.statusCode).toBe(201);
    const t1 = t1Res.json();
    expect(t1.status).toBe('active');
    expect(t1.role).toBeUndefined();

    // Arbitrary external logoUrl must be rejected (brandColor-only policy)
    const rejectLogoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: {
        displayName: 'Logo Rejected Biz',
        logoUrl: 'https://evil.example.com/logo.svg',
      },
    });
    expect(rejectLogoRes.statusCode).toBe(400);
    expect(rejectLogoRes.json().error.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(t1.logoUrl).toBeUndefined();

    const t2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { displayName: 'Tenant Beta' },
    });
    expect(t2Res.statusCode).toBe(201);
    const t2 = t2Res.json();

    // Operator tenant management should NOT depend on tenant_memberships
    expect(await db.select().from(tenantMemberships)).toHaveLength(0);

    // Default AI monthly quota should be 200 per business
    const subs = await db.select().from(subscriptions);
    expect(subs).toHaveLength(2);
    expect(subs.every((s) => s.aiMonthlyQuota === 200)).toBe(true);

    // List all tenants
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().tenants).toHaveLength(2);

    // Direct path access without switching session works cleanly
    const patchT2 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${t2.id}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { displayName: 'Tenant Beta Updated' },
    });
    expect(patchT2.statusCode).toBe(200);
    expect(patchT2.json().displayName).toBe('Tenant Beta Updated');

    // Legacy /owner/tenants/* routes are retired (404)
    const retiredSwitchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/owner/tenants/${t2.id}/switch`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(retiredSwitchRes.statusCode).toBe(404);
    expect(t1.id).not.toBe(t2.id);
  });

  it('2. blocks unauthenticated and non-operator users across ALL management routes (401/403)', async () => {
    const op = await seedOperatorAndLogin(app, db);
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/tenants',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { displayName: 'Protected Biz' },
    });
    const tenantId = createRes.json().id;

    const locRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: {
        name: 'Protected Branch',
        googleReviewUrl: 'https://g.page/r/protected/review',
        isPrimary: true,
      },
    });
    const locationId = locRes.json().id;

    // Seed a legacy non-admin owner user who even has a tenant_memberships 'owner' row AND a forged DB session
    const legacyOwner = await seedNonAdminUser(db, {
      email: 'legacy-owner-denied@test.com',
      businessName: 'Protected Legacy Sub',
      isPlatformAdmin: false,
      isActive: true,
      role: Roles.OWNER,
      withSession: true,
    });

    const targets = [
      { method: 'GET' as const, url: '/api/v1/admin/overview' },
      { method: 'GET' as const, url: '/api/v1/admin/usage' },
      { method: 'GET' as const, url: '/api/v1/admin/audit-logs' },
      { method: 'GET' as const, url: '/api/v1/admin/tenants' },
      { method: 'POST' as const, url: '/api/v1/admin/tenants', payload: { displayName: 'Rogue' } },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}` },
      { method: 'PATCH' as const, url: `/api/v1/admin/tenants/${tenantId}`, payload: { displayName: 'Hacked' } },
      { method: 'POST' as const, url: `/api/v1/admin/tenants/${tenantId}/suspend` },
      { method: 'POST' as const, url: `/api/v1/admin/tenants/${tenantId}/reactivate` },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/subscription` },
      { method: 'PATCH' as const, url: `/api/v1/admin/tenants/${tenantId}/subscription`, payload: { aiMonthlyQuota: 500 } },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/usage` },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/locations` },
      { method: 'POST' as const, url: `/api/v1/admin/tenants/${tenantId}/locations`, payload: { name: 'Rogue Loc' } },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services` },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/campaigns` },
      { method: 'GET' as const, url: `/api/v1/admin/tenants/${tenantId}/feedback` },
      { method: 'GET' as const, url: '/api/v1/auth/me' },
    ];

    for (const target of targets) {
      // Unauthenticated request -> 401
      const unauthRes = await app.inject({
        method: target.method,
        url: target.url,
        headers: target.method !== 'GET' ? { origin: 'http://localhost' } : undefined,
        payload: target.payload,
      });
      expect(unauthRes.statusCode).toBe(401);

      // Non-admin user presenting stale/forged session cookie -> 401 + session purged
      const staleRes = await app.inject({
        method: target.method,
        url: target.url,
        headers: target.method !== 'GET' ? { origin: 'http://localhost' } : undefined,
        cookies: { [AuthConstants.COOKIE_NAME]: legacyOwner.sessionCookie! },
        payload: target.payload,
      });
      expect(staleRes.statusCode).toBe(401);
    }

    // verifyTenantOwner also fails closed if invoked directly with a non-admin user ID
    let capturedStatus = 0;
    const mockReply: any = {
      status(code: number) {
        capturedStatus = code;
        return this;
      },
      send() {
        return this;
      },
    };
    const ctx = await verifyTenantOwner(db, legacyOwner.user.id, legacyOwner.tenant!.id, mockReply);
    expect(ctx).toBeNull();
    expect(capturedStatus).toBe(403);
  });

  it('3. enforces strict resource-level isolation between managed tenants (cross-tenant location/service/campaign mismatch -> 404)', async () => {
    const op = await seedOperatorAndLogin(app, db);

    const tA = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Business A' },
      })
    ).json();

    const tB = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Business B' },
      })
    ).json();

    const locA = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${tA.id}/locations`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: {
          name: 'Branch A',
          googleReviewUrl: 'https://g.page/r/branch-a/review',
        },
      })
    ).json();

    // Attempting to access Branch A under Business B's tenantId returns 404 LOCATION_NOT_FOUND
    const crossListServices = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tB.id}/locations/${locA.id}/services`,
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(crossListServices.statusCode).toBe(404);
    expect(crossListServices.json().error.code).toBe(ErrorCodes.LOCATION_NOT_FOUND);

    const crossCreateCampaign = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tB.id}/locations/${locA.id}/campaigns`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
      payload: { name: 'Cross Tenant Campaign' },
    });
    expect(crossCreateCampaign.statusCode).toBe(404);
    expect(crossCreateCampaign.json().error.code).toBe(ErrorCodes.LOCATION_NOT_FOUND);

    // Non-existent tenant UUID returns 404 TENANT_NOT_FOUND
    const missingTenantRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${crypto.randomUUID()}`,
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(missingTenantRes.statusCode).toBe(404);
    expect(missingTenantRes.json().error.code).toBe(ErrorCodes.TENANT_NOT_FOUND);
  });

  it('4. allows platform operator to inspect suspended tenants via verifyOperatorTenant while blocking public customer access', async () => {
    const op = await seedOperatorAndLogin(app, db);

    const goodTenant = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Tenant Good' },
      })
    ).json();

    const suspendedTenant = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Tenant To Be Suspended' },
      })
    ).json();

    const loc = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${suspendedTenant.id}/locations`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: {
          name: 'Suspended Branch',
          googleReviewUrl: 'https://g.page/r/susp-op/review',
        },
      })
    ).json();

    const camp = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${suspendedTenant.id}/locations/${loc.id}/campaigns`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { name: 'Suspended QR' },
      })
    ).json();

    await db
      .update(tenants)
      .set({ status: 'suspended' })
      .where(eq(tenants.id, suspendedTenant.id));

    // Operator management routes use verifyOperatorTenant and CAN inspect suspended businesses
    const operatorInspectRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${suspendedTenant.id}`,
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(operatorInspectRes.statusCode).toBe(200);
    expect(operatorInspectRes.json().tenant.status).toBe('suspended');

    // Public customer routes REMAIN strictly blocked for suspended businesses
    const publicQrRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/qr/${camp.code}`,
    });
    expect(publicQrRes.statusCode).toBe(403);
    expect(publicQrRes.json().error.code).toBe(ErrorCodes.TENANT_SUSPENDED);

    const publicSessionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${camp.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(publicSessionRes.statusCode).toBe(403);
    expect(publicSessionRes.json().error.code).toBe(ErrorCodes.TENANT_SUSPENDED);

    // verifyTenantOwner keeps blocking suspended tenants when active-only guard is invoked
    let suspStatus = 0;
    const mockSuspReply: any = {
      status(code: number) {
        suspStatus = code;
        return this;
      },
      send() {
        return this;
      },
    };
    const ownerStrictCheck = await verifyTenantOwner(db, op.user.id, suspendedTenant.id, mockSuspReply);
    expect(ownerStrictCheck).toBeNull();
    expect(suspStatus).toBe(403);

    const goodRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${goodTenant.id}`,
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(goodRes.statusCode).toBe(200);
    expect(goodRes.json().tenant.displayName).toBe('Tenant Good');
  });

  it('5. blocks public customer_session cookies from operator/auth endpoints (401 UNAUTHORIZED)', async () => {
    const op = await seedOperatorAndLogin(app, db);
    const tenant = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Public Isolation Bakery' },
      })
    ).json();

    const loc = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${tenant.id}/locations`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: {
          name: 'Main Bakery',
          googleReviewUrl: 'https://g.page/r/bakery/review',
        },
      })
    ).json();

    const camp = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${tenant.id}/locations/${loc.id}/campaigns`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { name: 'Counter QR' },
      })
    ).json();

    const custSessionRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/qr/${camp.code}/sessions`,
      headers: { origin: 'http://localhost:5173' },
    });
    const custCookie = custSessionRes.cookies.find(
      (c) => c.name === CustomerSessionConstants.COOKIE_NAME
    )!.value;

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
    });
    expect(meRes.statusCode).toBe(401);

    const adminTenantsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      cookies: { [CustomerSessionConstants.COOKIE_NAME]: custCookie },
    });
    expect(adminTenantsRes.statusCode).toBe(401);
  });

  it('6. verifies post-0005 FK semantics: deleting tenant sets session.activeTenantId=NULL; deleting user cascades sessions', async () => {
    const op = await seedOperatorAndLogin(app, db);

    const tenant = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/admin/tenants',
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
        payload: { displayName: 'Temporary Business' },
      })
    ).json();

    await db
      .update(sessions)
      .set({ activeTenantId: tenant.id })
      .where(eq(sessions.userId, op.user.id));

    // Deleting active tenant sets sessions.active_tenant_id = NULL without destroying operator session
    await db.delete(tenants).where(eq(tenants.id, tenant.id));

    const [sessionAfterTenantDelete] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, op.user.id));
    expect(sessionAfterTenantDelete).toBeDefined();
    expect(sessionAfterTenantDelete!.activeTenantId).toBeNull();

    const meAfterTenantDelete = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: op.cookie },
    });
    expect(meAfterTenantDelete.statusCode).toBe(200);
    expect(meAfterTenantDelete.json().activeTenant).toBeNull();

    // Deleting operator user cascades to delete their sessions
    await db.delete(users).where(eq(users.id, op.user.id));
    const sessionsAfterUserDelete = await db.select().from(sessions);
    expect(sessionsAfterUserDelete).toHaveLength(0);
  });
});
