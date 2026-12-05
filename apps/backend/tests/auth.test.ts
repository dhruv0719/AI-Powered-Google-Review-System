import { describe, it, expect, beforeEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { AuthConstants, ErrorCodes } from '@review-system/shared';
import { adminAuditLogs, sessions, tenants, users } from '../src/drizzle/schema.js';
import { verifyPassword } from '../src/utils/crypto.js';
import { bootstrapOperator } from '../scripts/bootstrap-operator.js';
import {
  createTestApp,
  seedNonAdminUser,
  seedOperatorAndLogin,
  seedTenantWithAdminAccess,
  type TestDb,
} from './setup.js';

describe('Operator Authentication & Session Integration Tests', () => {
  let app: FastifyInstance;
  let db: TestDb;

  beforeEach(async () => {
    const testSetup = await createTestApp();
    app = testSetup.app;
    db = testSetup.db;
  });

  it('1. disables public POST /api/v1/auth/register (404) and creates zero DB records', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'selfserve@example.com',
        password: 'Password123!',
        fullName: 'Self Serve',
        businessName: 'Forbidden Signup Ltd',
      },
    });

    expect(res.statusCode).toBe(404);

    const allUsers = await db.select().from(users);
    const allTenants = await db.select().from(tenants);
    const allSessions = await db.select().from(sessions);
    expect(allUsers).toHaveLength(0);
    expect(allTenants).toHaveLength(0);
    expect(allSessions).toHaveLength(0);
  });

  it('2. allows active operator to log in even with 0 tenants and 0 memberships, setting 24h cookie and audit log', async () => {
    const boot = await bootstrapOperator(db as any, {
      email: 'Founder@Platform.TEST',
      password: 'VeryStrongOperatorPass123!',
      fullName: 'Solo Founder',
    });
    expect(boot.action).toBe('created');
    expect(boot.user.email).toBe('founder@platform.test');

    // Stored hash must be Argon2id and never plaintext
    const [dbUserBefore] = await db
      .select()
      .from(users)
      .where(eq(users.id, boot.user.id))
      .limit(1);
    expect(dbUserBefore!.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword('VeryStrongOperatorPass123!', dbUserBefore!.passwordHash)).toBe(true);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: {
        email: '  FOUNDER@PLATFORM.TEST ',
        password: 'VeryStrongOperatorPass123!',
      },
    });

    expect(loginRes.statusCode).toBe(200);
    const body = loginRes.json();
    expect(body.user.email).toBe('founder@platform.test');
    expect(body.user.isPlatformAdmin).toBe(true);
    expect(body.user.isActive).toBe(true);
    expect(body.user.lastLoginAt).toBeTruthy();
    expect(body.user).not.toHaveProperty('passwordHash');
    expect(body.activeTenant).toBeNull();
    expect(body.availableTenants).toEqual([]);

    const sessionCookie = loginRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite?.toLowerCase()).toBe('lax');
    expect(sessionCookie?.maxAge).toBe(24 * 60 * 60);

    const [dbSession] = await db.select().from(sessions);
    expect(dbSession).toBeDefined();
    expect(dbSession!.activeTenantId).toBeNull();
    const expectedExpiry = Date.now() + 24 * 60 * 60 * 1000;
    expect(Math.abs(new Date(dbSession!.expiresAt).getTime() - expectedExpiry)).toBeLessThan(15_000);

    const audits = await db.select().from(adminAuditLogs);
    expect(audits.some((a) => a.action === 'auth.login_success' && a.actorEmail === 'founder@platform.test')).toBe(true);
  });

  it('3. rejects non-operator account (even owner with membership) on POST /login with 403 and creates zero sessions', async () => {
    const legacy = await seedNonAdminUser(db, {
      email: 'legacy-owner@example.com',
      password: 'LegacyOwnerPassword123!',
      businessName: 'Legacy Cafe',
      isPlatformAdmin: false,
      isActive: true,
      role: 'owner',
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: {
        email: legacy.user.email,
        password: legacy.password,
      },
    });

    expect(loginRes.statusCode).toBe(403);
    expect(loginRes.json().error.code).toBe(ErrorCodes.FORBIDDEN);

    const cookie = loginRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
    expect(cookie).toBeUndefined();

    const dbSessions = await db.select().from(sessions);
    expect(dbSessions).toHaveLength(0);

    const audits = await db.select().from(adminAuditLogs);
    expect(audits.some((a) => a.action === 'auth.login_denied_non_operator')).toBe(true);
  });

  it('4. rejects deactivated operator (isPlatformAdmin=true, isActive=false) on POST /login with 403', async () => {
    const deactivated = await seedNonAdminUser(db, {
      email: 'deactivated-admin@example.com',
      password: 'OperatorPassword123!',
      isPlatformAdmin: true,
      isActive: false,
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: {
        email: deactivated.user.email,
        password: deactivated.password,
      },
    });

    expect(loginRes.statusCode).toBe(403);
    expect(loginRes.json().error.code).toBe(ErrorCodes.FORBIDDEN);

    const dbSessions = await db.select().from(sessions);
    expect(dbSessions).toHaveLength(0);
  });

  it('5. rejects invalid password or unknown email with 401 INVALID_CREDENTIALS and logs failure audit', async () => {
    const { email } = await seedOperatorAndLogin(app, db, {
      email: 'valid-op@example.com',
      password: 'RealOperatorPassword123!',
    });

    const wrongPass = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: {
        email,
        password: 'WrongPassword123!',
      },
    });
    expect(wrongPass.statusCode).toBe(401);
    expect(wrongPass.json().error.code).toBe(ErrorCodes.INVALID_CREDENTIALS);

    // Unknown email executes constant-time dummy verification path cleanly
    const wrongEmail = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: {
        email: 'nobody@example.com',
        password: 'RealOperatorPassword123!',
      },
    });
    expect(wrongEmail.statusCode).toBe(401);
    expect(wrongEmail.json().error.code).toBe(ErrorCodes.INVALID_CREDENTIALS);

    const audits = await db.select().from(adminAuditLogs);
    expect(audits.filter((a) => a.action === 'auth.login_failed')).toHaveLength(2);
  });

  it('6. immediately revokes and deletes any stale session held by a non-admin or inactive user on first request', async () => {
    const staleNonAdmin = await seedNonAdminUser(db, {
      email: 'stale-nonadmin@example.com',
      businessName: 'Old Self-Serve Biz',
      isPlatformAdmin: false,
      isActive: true,
      withSession: true,
    });

    const deactivatedAdmin = await seedNonAdminUser(db, {
      email: 'stale-deactivated@example.com',
      isPlatformAdmin: true,
      isActive: false,
      withSession: true,
    });

    // Sanity check: both sessions exist before request
    expect(await db.select().from(sessions)).toHaveLength(2);

    const nonAdminRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: staleNonAdmin.sessionCookie! },
    });
    expect(nonAdminRes.statusCode).toBe(401);
    expect(nonAdminRes.json().error.code).toBe(ErrorCodes.UNAUTHORIZED);
    const cleared1 = nonAdminRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
    expect(cleared1?.value).toBe('');

    const deactivatedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      cookies: { [AuthConstants.COOKIE_NAME]: deactivatedAdmin.sessionCookie! },
    });
    expect(deactivatedRes.statusCode).toBe(401);
    const cleared2 = deactivatedRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
    expect(cleared2?.value).toBe('');

    // Both stale sessions were deleted from PostgreSQL
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('7. rejects expired operator session, deletes it from DB, and clears cookie', async () => {
    const { cookie } = await seedOperatorAndLogin(app, db, {
      email: 'sessionexp@example.com',
      password: 'OperatorPassword123!',
    });

    const validRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });
    expect(validRes.statusCode).toBe(200);

    await db.update(sessions).set({
      expiresAt: new Date(Date.now() - 3600 * 1000),
    });

    const expiredRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: cookie },
    });

    expect(expiredRes.statusCode).toBe(401);
    expect(expiredRes.json().error.code).toBe(ErrorCodes.UNAUTHORIZED);

    const clearedCookie = expiredRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
    expect(clearedCookie?.value).toBe('');
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('8. revokes current session on POST /logout and revokes all sessions on POST /logout-all', async () => {
    const { email, password, cookie: cookie1 } = await seedOperatorAndLogin(app, db, {
      email: 'sessions-op@example.com',
      password: 'OperatorPassword123!',
    });

    // Second concurrent operator session
    const login2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email, password },
    });
    const cookie2 = login2.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME)!.value;

    // Logout single session (cookie1)
    const logout1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie1 },
    });
    expect(logout1.statusCode).toBe(200);
    expect(logout1.json().status).toBe('logged_out');

    const check1 = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: cookie1 },
    });
    expect(check1.statusCode).toBe(401);

    // cookie2 is still valid
    const check2 = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      cookies: { [AuthConstants.COOKIE_NAME]: cookie2 },
    });
    expect(check2.statusCode).toBe(200);

    // Third session then logout-all revokes both active sessions
    const login3 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email, password },
    });
    const cookie3 = login3.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME)!.value;

    const logoutAll = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout-all',
      headers: { origin: 'http://localhost' },
      cookies: { [AuthConstants.COOKIE_NAME]: cookie3 },
    });
    expect(logoutAll.statusCode).toBe(200);
    expect(logoutAll.json().status).toBe('logged_out_all');

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          cookies: { [AuthConstants.COOKIE_NAME]: cookie2 },
        })
      ).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          cookies: { [AuthConstants.COOKIE_NAME]: cookie3 },
        })
      ).statusCode
    ).toBe(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('9. returns operator profile and managed tenant list on GET and POST /me', async () => {
    const seeded = await seedTenantWithAdminAccess(app, db, {
      email: 'profile@example.com',
      businessName: 'Profile Auto',
    });

    for (const method of ['GET', 'POST'] as const) {
      const meRes = await app.inject({
        method,
        url: '/api/v1/auth/me',
        headers: method === 'POST' ? { origin: 'http://localhost' } : undefined,
        cookies: { [AuthConstants.COOKIE_NAME]: seeded.cookie },
      });

      expect(meRes.statusCode).toBe(200);
      const body = meRes.json();
      expect(body.user.email).toBe('profile@example.com');
      expect(body.user.isPlatformAdmin).toBe(true);
      expect(body.activeTenant.displayName).toBe('Profile Auto');
      expect(body.availableTenants).toHaveLength(1);
    }
  });

  it('10. enforces fail-closed Origin/Referer policy on POST /login (valid, invalid, and missing headers)', async () => {
    await bootstrapOperator(db as any, {
      email: 'csrf-login@example.com',
      password: 'OperatorPassword123!',
    });

    // Missing both Origin and Referer fails closed with 403 FORBIDDEN
    const missingHeadersRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'csrf-login@example.com',
        password: 'OperatorPassword123!',
      },
    });
    expect(missingHeadersRes.statusCode).toBe(403);
    expect(missingHeadersRes.json().error.code).toBe(ErrorCodes.FORBIDDEN);
    expect(missingHeadersRes.json().error.message).toBe(
      'Origin or Referer header required for state-changing requests'
    );

    // Untrusted Origin fails closed with 403 FORBIDDEN
    const evilOriginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://attacker.example.com' },
      payload: {
        email: 'csrf-login@example.com',
        password: 'OperatorPassword123!',
      },
    });
    expect(evilOriginRes.statusCode).toBe(403);
    expect(evilOriginRes.json().error.code).toBe(ErrorCodes.FORBIDDEN);

    // Untrusted Referer fails closed with 403 FORBIDDEN
    const evilRefererRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { referer: 'https://attacker.example.com/phish' },
      payload: {
        email: 'csrf-login@example.com',
        password: 'OperatorPassword123!',
      },
    });
    expect(evilRefererRes.statusCode).toBe(403);
    expect(evilRefererRes.json().error.code).toBe(ErrorCodes.FORBIDDEN);

    // Valid Referer fallback (without Origin) succeeds
    const trustedRefererRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { referer: 'http://localhost:5173/operator/login' },
      payload: {
        email: 'csrf-login@example.com',
        password: 'OperatorPassword123!',
      },
    });
    expect(trustedRefererRes.statusCode).toBe(200);

    // Valid Origin succeeds
    const trustedOriginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        email: 'csrf-login@example.com',
        password: 'OperatorPassword123!',
      },
    });
    expect(trustedOriginRes.statusCode).toBe(200);
  });

  it('11. enforces route-level rate limiting on POST /login with 429 RATE_LIMITED', async () => {
    const limitedSetup = await createTestApp({
      rateLimitOverrides: {
        authLoginMax: 2,
      },
    });
    const limitedApp = limitedSetup.app;

    const r1 = await limitedApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email: 'wrong@example.com', password: 'Password12345!' },
    });
    expect(r1.statusCode).toBe(401);

    const r2 = await limitedApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email: 'wrong@example.com', password: 'Password12345!' },
    });
    expect(r2.statusCode).toBe(401);

    const r3 = await limitedApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost' },
      payload: { email: 'wrong@example.com', password: 'Password12345!' },
    });
    expect(r3.statusCode).toBe(429);
    expect(r3.json().error.code).toBe(ErrorCodes.RATE_LIMITED);
    expect(r3.headers['retry-after']).toBeDefined();
  });
});
