import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { and, eq } from 'drizzle-orm';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import * as schema from '../src/drizzle/schema.js';
import { setTestDb } from '../src/db/index.js';
import { buildServer, BuildServerOptions } from '../src/server.js';
import { bootstrapOperator } from '../scripts/bootstrap-operator.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
} from '../src/utils/crypto.js';
import { AuthConstants } from '@review-system/shared';
import { FastifyInstance } from 'fastify';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsFolder = path.resolve(__dirname, '../drizzle/migrations');

export type TestDb = ReturnType<typeof drizzle<typeof schema>>;

export async function createTestApp(
  options?: BuildServerOptions
): Promise<{ app: FastifyInstance; db: TestDb; client: PGlite }> {
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'test-secret-at-least-32-characters-long-1234!';

  // In-memory fresh PGlite instance for each test suite
  const client = new PGlite();
  const db = drizzle(client, { schema });

  // Run real Drizzle SQL migrations
  await migrate(db, { migrationsFolder });

  setTestDb(db as any);

  const app = buildServer(options);
  await app.ready();

  return { app, db, client };
}

export async function seedOperatorAndLogin(
  app: FastifyInstance,
  db: TestDb,
  options?: {
    email?: string;
    password?: string;
    fullName?: string;
  }
) {
  const email = options?.email ?? 'operator@platform.test';
  const password = options?.password ?? 'OperatorPass123!';
  const fullName = options?.fullName ?? 'Platform Operator';

  const boot = await bootstrapOperator(db as any, {
    email,
    password,
    fullName,
  });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin: 'http://localhost' },
    payload: { email, password },
  });

  if (loginRes.statusCode !== 200) {
    throw new Error(
      `seedOperatorAndLogin failed with status ${loginRes.statusCode}: ${loginRes.body}`
    );
  }

  const cookie = loginRes.cookies.find((c) => c.name === AuthConstants.COOKIE_NAME);
  if (!cookie) {
    throw new Error('seedOperatorAndLogin did not receive session cookie');
  }

  return {
    user: boot.user,
    email,
    password,
    cookie: cookie.value,
    body: loginRes.json(),
    loginRes,
  };
}

export async function seedTenantWithAdminAccess(
  app: FastifyInstance,
  db: TestDb,
  options?: {
    businessName?: string;
    email?: string;
    password?: string;
    fullName?: string;
    slug?: string;
  }
) {
  const [existingOp] = await db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.isPlatformAdmin, true), eq(schema.users.isActive, true)))
    .limit(1);

  let auth: {
    user: { id: string; email: string; fullName: string; isPlatformAdmin: boolean; isActive: boolean };
    email: string;
    password: string;
    cookie: string;
    body: any;
  };

  if (!existingOp) {
    const loggedIn = await seedOperatorAndLogin(app, db, {
      email: options?.email,
      password: options?.password,
      fullName: options?.fullName,
    });
    auth = loggedIn;
  } else {
    const rawToken = generateSessionToken();
    await db.insert(schema.sessions).values({
      tokenHash: hashSessionToken(rawToken),
      userId: existingOp.id,
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    });
    auth = {
      user: {
        id: existingOp.id,
        email: existingOp.email,
        fullName: existingOp.fullName,
        isPlatformAdmin: existingOp.isPlatformAdmin,
        isActive: existingOp.isActive,
      },
      email: existingOp.email,
      password: options?.password ?? 'OperatorPass123!',
      cookie: rawToken,
      body: {
        user: {
          id: existingOp.id,
          email: existingOp.email,
          fullName: existingOp.fullName,
          isPlatformAdmin: existingOp.isPlatformAdmin,
          createdAt: existingOp.createdAt.toISOString(),
        },
      },
    };
  }

  const createRes = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/tenants',
    headers: { origin: 'http://localhost' },
    cookies: { [AuthConstants.COOKIE_NAME]: auth.cookie },
    payload: {
      displayName: options?.businessName ?? 'Test Business',
      slug: options?.slug,
    },
  });

  if (createRes.statusCode !== 201) {
    throw new Error(
      `seedTenantWithAdminAccess tenant creation failed (${createRes.statusCode}): ${createRes.body}`
    );
  }

  const tenant = createRes.json();

  await db
    .update(schema.sessions)
    .set({ activeTenantId: tenant.id })
    .where(eq(schema.sessions.userId, auth.user.id));

  return {
    res: createRes,
    cookie: auth.cookie,
    email: auth.email,
    password: auth.password,
    tenantId: tenant.id as string,
    body: {
      user: auth.body.user,
      activeTenant: tenant,
      availableTenants: [tenant],
    },
  };
}

export async function seedNonAdminUser(
  db: TestDb,
  options?: {
    email?: string;
    password?: string;
    fullName?: string;
    businessName?: string;
    isPlatformAdmin?: boolean;
    isActive?: boolean;
    role?: string;
    withSession?: boolean;
  }
) {
  const email = (options?.email ?? `legacy-${crypto.randomUUID().slice(0, 8)}@example.com`).toLowerCase();
  const password = options?.password ?? 'LegacyPass123!';
  const fullName = options?.fullName ?? 'Legacy Owner';
  const passwordHash = await hashPassword(password);

  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash,
      fullName,
      isPlatformAdmin: options?.isPlatformAdmin ?? false,
      isActive: options?.isActive ?? true,
    })
    .returning();

  let tenant: typeof schema.tenants.$inferSelect | null = null;
  if (options?.businessName) {
    const slug = `legacy-${crypto.randomUUID().slice(0, 8)}`;
    const [createdTenant] = await db
      .insert(schema.tenants)
      .values({
        displayName: options.businessName,
        slug,
        status: 'active',
      })
      .returning();
    tenant = createdTenant!;

    await db.insert(schema.tenantMemberships).values({
      userId: user!.id,
      tenantId: tenant.id,
      role: options?.role ?? 'owner',
    });

    await db.insert(schema.subscriptions).values({
      tenantId: tenant.id,
      plan: 'pilot_free',
      status: 'active',
    });
  }

  let sessionCookie: string | null = null;
  let tokenHash: string | null = null;
  if (options?.withSession) {
    sessionCookie = generateSessionToken();
    tokenHash = hashSessionToken(sessionCookie);
    await db.insert(schema.sessions).values({
      tokenHash,
      userId: user!.id,
      activeTenantId: tenant?.id ?? null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
  }

  return {
    user: user!,
    tenant,
    password,
    sessionCookie,
    tokenHash,
  };
}
