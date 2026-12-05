import { describe, it, expect, beforeEach } from 'vitest';
import { createTestApp, seedTenantWithAdminAccess } from './setup.js';
import { FastifyInstance } from 'fastify';
import { ErrorCodes, AuthConstants, ServiceDTO } from '@review-system/shared';
import { tenants } from '../src/drizzle/schema.js';
import { eq } from 'drizzle-orm';

describe('Service Catalogue Management Integration Tests', () => {
  let app: FastifyInstance;
  let db: any;

  beforeEach(async () => {
    const testSetup = await createTestApp();
    app = testSetup.app;
    db = testSetup.db;
  });

  // Helper to provision operator session, managed tenant, and primary location
  async function setupUserAndLocation(email: string, businessName: string) {
    const { cookie, tenantId } = await seedTenantWithAdminAccess(app, db, {
      email,
      businessName,
    });

    // Create location
    const locRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Main Service Center' },
    });

    const locationId = locRes.json().id;

    return { cookie, tenantId, locationId };
  }

  // 1. Create service successfully
  it('1. should create a service scoped to a physical location', async () => {
    const { cookie, tenantId, locationId } = await setupUserAndLocation(
      'svc_create@test.com',
      'Apex Garage'
    );

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: {
        name: 'Oil Change',
        description: 'Complete synthetic oil replacement with new filter',
        displayOrder: 1,
      },
    });

    expect(res.statusCode).toBe(201);
    const body: ServiceDTO = res.json();
    expect(body.name).toBe('Oil Change');
    expect(body.description).toBe('Complete synthetic oil replacement with new filter');
    expect(body.displayOrder).toBe(1);
    expect(body.isActive).toBe(true);
    expect(body.tenantId).toBe(tenantId);
    expect(body.locationId).toBe(locationId);
  });

  // 2. List services ordered by displayOrder
  it('2. should list services ordered by displayOrder ASC', async () => {
    const { cookie, tenantId, locationId } = await setupUserAndLocation(
      'svc_list@test.com',
      'Auto Order Shop'
    );

    // Create services with varying display orders
    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Service Order 10', displayOrder: 10 },
    });

    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Service Order 1', displayOrder: 1 },
    });

    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Service Order 5', displayOrder: 5 },
    });

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });

    expect(listRes.statusCode).toBe(200);
    const items: ServiceDTO[] = listRes.json().services;
    expect(items).toHaveLength(3);
    expect(items[0].name).toBe('Service Order 1');
    expect(items[1].name).toBe('Service Order 5');
    expect(items[2].name).toBe('Service Order 10');
  });

  // 3. Update service details and soft-deactivate
  it('3. should update service details and soft-deactivate via PATCH', async () => {
    const { cookie, tenantId, locationId } = await setupUserAndLocation(
      'svc_patch@test.com',
      'Patch Shop'
    );

    const created = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: cookie },
        payload: { name: 'Brake Inspection', displayOrder: 2 },
      })
    ).json();

    // Update details
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services/${created.id}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: {
        name: 'Brake & Rotor Service',
        displayOrder: 1,
      },
    });

    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().name).toBe('Brake & Rotor Service');
    expect(patchRes.json().displayOrder).toBe(1);

    // Soft-deactivate
    const deactRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services/${created.id}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { isActive: false },
    });

    expect(deactRes.statusCode).toBe(200);
    expect(deactRes.json().isActive).toBe(false);

    // Verify active filter omits deactivated service
    const activeList = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services?status=active`,
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });
    expect(activeList.json().services).toHaveLength(0);

    // Verify all filter includes it
    const allList = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services?status=all`,
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });
    expect(allList.json().services).toHaveLength(1);
    expect(allList.json().services[0].id).toBe(created.id);
  });

  // 4. Cross-tenant isolation
  it('4. should prevent User A from reading or modifying User B services (404)', async () => {
    const userA = await setupUserAndLocation('alice_svc@test.com', 'Alice Auto');
    const userB = await setupUserAndLocation('bob_svc@test.com', 'Bob Auto');

    // User B creates a service
    const serviceB = (
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/tenants/${userB.tenantId}/locations/${userB.locationId}/services`,
        headers: { origin: 'http://localhost' },
        cookies: { [AuthConstants.COOKIE_NAME]: userB.cookie },
        payload: { name: 'Bob Private Service' },
      })
    ).json();

    // Alice attempts to access User B's service -> 404
    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${userA.tenantId}/locations/${userA.locationId}/services/${serviceB.id}`,
      cookies: { [AuthConstants.COOKIE_NAME]: userA.cookie },
    });
    expect(getRes.statusCode).toBe(404);
    expect(getRes.json().error.code).toBe(ErrorCodes.SERVICE_NOT_FOUND);

    // Alice attempts to PATCH User B's service -> 404
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${userA.tenantId}/locations/${userA.locationId}/services/${serviceB.id}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: userA.cookie },
      payload: { name: 'Alice Tampered Name' },
    });
    expect(patchRes.statusCode).toBe(404);
    expect(patchRes.json().error.code).toBe(ErrorCodes.SERVICE_NOT_FOUND);
  });

  // 5. Operator inspection allowed for suspended tenant via verifyOperatorLocation while public access stays blocked
  it('5. should allow platform operator service inspection on a suspended tenant while keeping public QR blocked', async () => {
    const { cookie, tenantId, locationId } = await setupUserAndLocation(
      'svc_susp@test.com',
      'Suspended Garage'
    );

    const svcBefore = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Diagnostics' },
    });
    expect(svcBefore.statusCode).toBe(201);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { googleReviewUrl: 'https://g.page/r/garage/review' },
    });
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/campaigns`,
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
      payload: { name: 'Service QR' },
    });

    // Suspend tenant in DB
    await db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, tenantId));

    // Operator CAN list services to inspect suspended account
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenantId}/locations/${locationId}/services`,
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().services).toHaveLength(1);

    // Public QR remains strictly blocked with 403 TENANT_SUSPENDED
    const pubRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/qr/${campRes.json().code}`,
    });
    expect(pubRes.statusCode).toBe(403);
    expect(pubRes.json().error.code).toBe(ErrorCodes.TENANT_SUSPENDED);
  });
});
