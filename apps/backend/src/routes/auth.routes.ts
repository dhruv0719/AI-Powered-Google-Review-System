import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { users, tenants, sessions } from '../drizzle/schema.js';
import {
  verifyPassword,
  getDummyPasswordHash,
  generateSessionToken,
  hashSessionToken,
} from '../utils/crypto.js';
import { recordAdminAuditLog } from '../utils/audit.js';
import { toSafeErrorFields } from '../utils/safe_logging.js';
import { verifyAuthenticatedOrigin } from '../utils/csrf.js';
import {
  LoginSchema,
  ErrorCodes,
  AuthConstants,
  UserDTO,
  TenantDTO,
  Role,
  Roles,
  TenantStatus,
} from '@review-system/shared';
import { requirePlatformAdmin } from '../plugins/auth.js';
import { getEnv } from '../config/env.js';

function setSessionCookie(reply: FastifyReply, token: string) {
  const env = getEnv();
  const maxAge = env.OPERATOR_SESSION_TTL_HOURS * 60 * 60; // seconds

  reply.setCookie(AuthConstants.COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax',
    domain: env.COOKIE_DOMAIN,
    maxAge,
  });
}

function clearSessionCookie(reply: FastifyReply) {
  const env = getEnv();
  reply.clearCookie(AuthConstants.COOKIE_NAME, {
    path: '/',
    domain: env.COOKIE_DOMAIN,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax',
  });
}

function toUserDTO(user: {
  id: string;
  email: string;
  fullName: string;
  isPlatformAdmin: boolean;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}): UserDTO {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    isPlatformAdmin: user.isPlatformAdmin,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
  };
}

function toTenantDTO(
  tenant: {
    id: string;
    slug: string;
    displayName: string;
    status: string;
    brandColor: string | null;
  },
  role: Role = Roles.OWNER
): TenantDTO {
  return {
    id: tenant.id,
    slug: tenant.slug,
    displayName: tenant.displayName,
    role,
    status: tenant.status as TenantStatus,
    brandColor: tenant.brandColor,
  };
}

interface AuthRateLimitBucket {
  count: number;
  resetAt: number;
}

/**
 * High-performance, bounded in-memory rate limiter for authentication routes (/login and /register).
 *
 * DESIGN INVARIANTS:
 * 1. Prehandler Independence: Executes its own check without depending on Fastify internal
 *    `kRateLimit` symbols, ensuring it cannot be skipped if other prehandlers or route hooks run.
 * 2. Bounded Storage: Strict 10,000 key ceiling with LRU / expired-bucket eviction, preventing memory exhaustion.
 * 3. Anti-Enumeration: Keys strictly by client IP (`auth:login:ip:${ip}`), never by email or username.
 * 4. Anti-DoS: Uses a 60-second sliding/rolling window; never locks out accounts permanently.
 * 5. Hash Resource Protection: Capped to 5 login attempts and 3 registration attempts per minute per IP
 *    to protect 0.1 vCPU / 512 MB instances from Argon2id CPU/RAM saturation.
 */
export class BoundedAuthRateLimiter {
  private readonly store = new Map<string, AuthRateLimitBucket>();
  private readonly maxKeys: number;
  private readonly windowMs: number;

  constructor(options?: { maxKeys?: number; windowMs?: number }) {
    this.maxKeys = options?.maxKeys ?? 10_000;
    this.windowMs = options?.windowMs ?? 60_000;
  }

  public checkAndIncrement(
    key: string,
    limit: number
  ): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
    if (limit <= 0) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(this.windowMs / 1000),
        remaining: 0,
      };
    }

    const now = Date.now();
    const entry = this.store.get(key);

    if (entry && now < entry.resetAt) {
      if (entry.count >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
          remaining: 0,
        };
      }
      entry.count += 1;
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: limit - entry.count,
      };
    }

    if (this.store.size >= this.maxKeys && !this.store.has(key)) {
      this.evict();
    }

    this.store.set(key, {
      count: 1,
      resetAt: now + this.windowMs,
    });

    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: limit - 1,
    };
  }

  private evict(): void {
    const now = Date.now();
    for (const [k, v] of this.store.entries()) {
      if (now >= v.resetAt) {
        this.store.delete(k);
      }
    }
    if (this.store.size >= this.maxKeys) {
      const toDelete = Math.max(1, Math.floor(this.maxKeys * 0.1));
      let count = 0;
      for (const k of this.store.keys()) {
        this.store.delete(k);
        count++;
        if (count >= toDelete) break;
      }
    }
  }

  public clear(): void {
    this.store.clear();
  }

  public get size(): number {
    return this.store.size;
  }
}

export interface AuthRoutesOptions {
  rateLimitOverrides?: {
    loginMax?: number;
    registerMax?: number;
  };
  rateLimiter?: BoundedAuthRateLimiter;
}

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (
  fastify: FastifyInstance,
  opts?: AuthRoutesOptions
) => {
  const initialEnv = getEnv();
  const isTest = initialEnv.NODE_ENV === 'test';

  const loginMax = opts?.rateLimitOverrides?.loginMax ?? (isTest ? 1000 : 5);
  const rateLimiter = opts?.rateLimiter ?? new BoundedAuthRateLimiter();

  // 1. Operator Login (public registration /register intentionally retired)
  fastify.post(
    '/login',
    {
      preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
        const key = `auth:login:ip:${request.clientIp}`;
        const res = rateLimiter.checkAndIncrement(key, loginMax);
        if (!res.allowed) {
          reply.header('Retry-After', String(res.retryAfterSeconds));
          return reply.status(429).send({
            error: {
              code: ErrorCodes.RATE_LIMITED,
              message: 'Too many login attempts. Please try again in a few minutes.',
            },
          });
        }
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      // Fail-closed browser login origin policy in all environments (rejects untrusted or missing
      // Origin and Referer with 403). Non-browser provisioning uses the out-of-band operator:bootstrap
      // CLI rather than an HTTP login exception; integration tests explicitly supply trusted Origin.
      if (!verifyAuthenticatedOrigin(request, reply, { requireHeader: true })) {
        return;
      }

      const parseResult = LoginSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid login input',
            details: parseResult.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const email = parseResult.data.email.trim().toLowerCase();
      const { password } = parseResult.data;
      const db = getDb();
      const env = getEnv();

      const [foundUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      const passwordHashToVerify = foundUser?.passwordHash ?? (await getDummyPasswordHash());
      const valid = await verifyPassword(password, passwordHashToVerify);

      if (!foundUser || !valid) {
        await recordAdminAuditLog(db, {
          actorUserId: foundUser?.id ?? null,
          actorEmail: email,
          action: 'auth.login_failed',
          targetEntityType: 'user',
          targetEntityId: foundUser?.id ?? null,
          metadata: { reason: foundUser ? 'invalid_password' : 'unknown_email' },
          ipAddress: request.clientIp ?? request.ip ?? null,
        }).catch((err) =>
          request.log.error(
            {
              requestId: request.id,
              ...toSafeErrorFields(err, {
                fallbackErrorCode: 'AUDIT_LOG_WRITE_FAILED',
                fallbackReasonCode: 'AUDIT_LOG_WRITE_FAILED',
              }),
            },
            'Failed to write login failure audit log'
          )
        );

        return reply.status(401).send({
          error: {
            code: ErrorCodes.INVALID_CREDENTIALS,
            message: 'Invalid email or password',
          },
        });
      }

      if (!foundUser.isPlatformAdmin || !foundUser.isActive) {
        await recordAdminAuditLog(db, {
          actorUserId: foundUser.id,
          actorEmail: foundUser.email,
          action: 'auth.login_denied_non_operator',
          targetEntityType: 'user',
          targetEntityId: foundUser.id,
          metadata: {
            isPlatformAdmin: foundUser.isPlatformAdmin,
            isActive: foundUser.isActive,
          },
          ipAddress: request.clientIp ?? request.ip ?? null,
        }).catch((err) =>
          request.log.error(
            {
              requestId: request.id,
              ...toSafeErrorFields(err, {
                fallbackErrorCode: 'AUDIT_LOG_WRITE_FAILED',
                fallbackReasonCode: 'AUDIT_LOG_WRITE_FAILED',
              }),
            },
            'Failed to write operator denial audit log'
          )
        );

        return reply.status(403).send({
          error: {
            code: ErrorCodes.FORBIDDEN,
            message: 'Platform operator access required',
          },
        });
      }

      const allTenants = await db
        .select()
        .from(tenants)
        .orderBy(asc(tenants.createdAt));

      const primaryTenant = allTenants[0] ?? null;
      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const now = new Date();
      const expiresAt = new Date(
        now.getTime() + env.OPERATOR_SESSION_TTL_HOURS * 60 * 60 * 1000
      );

      await db.transaction(async (tx) => {
        await tx.insert(sessions).values({
          tokenHash,
          userId: foundUser.id,
          activeTenantId: primaryTenant?.id ?? null,
          expiresAt,
        });

        await tx
          .update(users)
          .set({
            lastLoginAt: now,
            updatedAt: now,
          })
          .where(eq(users.id, foundUser.id));

        await recordAdminAuditLog(tx, {
          actorUserId: foundUser.id,
          actorEmail: foundUser.email,
          action: 'auth.login_success',
          targetEntityType: 'user',
          targetEntityId: foundUser.id,
          metadata: { activeTenantId: primaryTenant?.id ?? null },
          ipAddress: request.clientIp ?? request.ip ?? null,
        });
      });

      setSessionCookie(reply, rawToken);

      const userDTO = toUserDTO({
        ...foundUser,
        lastLoginAt: now,
      });

      const activeTenantDTO = primaryTenant ? toTenantDTO(primaryTenant) : null;
      const availableTenants: TenantDTO[] = allTenants.map((t) => toTenantDTO(t));

      return reply.status(200).send({
        user: userDTO,
        activeTenant: activeTenantDTO,
        availableTenants,
      });
    }
  );

  // 2. Logout current session
  fastify.post(
    '/logout',
    { preHandler: [requirePlatformAdmin] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const db = getDb();
      if (request.session) {
        await db.delete(sessions).where(eq(sessions.tokenHash, request.session.tokenHash));
      }
      await recordAdminAuditLog(db, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        action: 'auth.logout',
        targetEntityType: 'user',
        targetEntityId: request.user!.id,
        ipAddress: request.clientIp ?? request.ip ?? null,
      }).catch((err) =>
        request.log.error(
          {
            requestId: request.id,
            ...toSafeErrorFields(err, {
              fallbackErrorCode: 'AUDIT_LOG_WRITE_FAILED',
              fallbackReasonCode: 'AUDIT_LOG_WRITE_FAILED',
            }),
          },
          'Failed to write logout audit log'
        )
      );

      clearSessionCookie(reply);
      return reply.status(200).send({ status: 'logged_out' });
    }
  );

  // 3. Logout all sessions for current operator
  fastify.post(
    '/logout-all',
    { preHandler: [requirePlatformAdmin] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const db = getDb();
      await db.delete(sessions).where(eq(sessions.userId, request.user!.id));
      await recordAdminAuditLog(db, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        action: 'auth.logout_all',
        targetEntityType: 'user',
        targetEntityId: request.user!.id,
        ipAddress: request.clientIp ?? request.ip ?? null,
      }).catch((err) =>
        request.log.error(
          {
            requestId: request.id,
            ...toSafeErrorFields(err, {
              fallbackErrorCode: 'AUDIT_LOG_WRITE_FAILED',
              fallbackReasonCode: 'AUDIT_LOG_WRITE_FAILED',
            }),
          },
          'Failed to write logout-all audit log'
        )
      );

      clearSessionCookie(reply);
      return reply.status(200).send({ status: 'logged_out_all' });
    }
  );

  // 4. Me
  fastify.post(
    '/me',
    { preHandler: [requirePlatformAdmin] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      return handleGetMe(request, reply);
    }
  );
  fastify.get(
    '/me',
    { preHandler: [requirePlatformAdmin] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      return handleGetMe(request, reply);
    }
  );
};

async function handleGetMe(request: FastifyRequest, reply: FastifyReply) {
  const db = getDb();

  const allTenants = await db
    .select()
    .from(tenants)
    .orderBy(asc(tenants.createdAt));

  const availableTenants: TenantDTO[] = allTenants.map((t) => toTenantDTO(t));
  const userDTO = toUserDTO(request.user!);
  const activeTenantDTO: TenantDTO | null = request.activeTenant
    ? toTenantDTO(request.activeTenant, request.membership?.role ?? Roles.OWNER)
    : null;

  return reply.status(200).send({
    user: userDTO,
    activeTenant: activeTenantDTO,
    availableTenants,
  });
}
