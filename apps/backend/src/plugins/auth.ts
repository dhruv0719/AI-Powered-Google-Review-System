import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { eq, and } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { sessions, users, tenants, tenantMemberships } from '../drizzle/schema.js';
import { hashSessionToken } from '../utils/crypto.js';
import { AuthConstants, ErrorCodes, Role, Roles, TenantStatus } from '@review-system/shared';
import { getEnv } from '../config/env.js';
import { verifyAuthenticatedOrigin } from '../utils/csrf.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: {
      id: string;
      email: string;
      fullName: string;
      isPlatformAdmin: boolean;
      isActive: boolean;
      lastLoginAt: Date | null;
      createdAt: Date;
    };
    session?: {
      tokenHash: string;
      activeTenantId: string | null;
      expiresAt: Date;
    };
    activeTenant?: {
      id: string;
      slug: string;
      displayName: string;
      status: TenantStatus;
      brandColor: string | null;
    };
    membership?: {
      role: Role;
    };
  }
}

const authPlugin: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // Hook to parse and validate session on every request
  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const rawToken = request.cookies[AuthConstants.COOKIE_NAME];

    if (!rawToken) {
      return;
    }

    const tokenHash = hashSessionToken(rawToken);
    const db = getDb();
    const env = getEnv();
    const now = new Date();

    // Query session with user and optional active tenant/membership
    const rows = await db
      .select({
        session: sessions,
        user: users,
        tenant: tenants,
        membership: tenantMemberships,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .leftJoin(tenants, eq(sessions.activeTenantId, tenants.id))
      .leftJoin(
        tenantMemberships,
        and(
          eq(tenantMemberships.userId, sessions.userId),
          eq(tenantMemberships.tenantId, sessions.activeTenantId)
        )
      )
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);

    const found = rows[0];

    if (!found) {
      return;
    }

    // Check expiration and active platform-operator privilege invariant
    if (
      found.session.expiresAt <= now ||
      !found.user.isPlatformAdmin ||
      !found.user.isActive
    ) {
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
      reply.clearCookie(AuthConstants.COOKIE_NAME, {
        path: '/',
        domain: env.COOKIE_DOMAIN,
        secure: env.COOKIE_SECURE,
        sameSite: 'lax',
      });
      return;
    }

    // CSRF Protection on state-changing requests using cookie
    if (
      request.cookies[AuthConstants.COOKIE_NAME] &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
    ) {
      if (!verifyAuthenticatedOrigin(request, reply, { requireHeader: true })) {
        return;
      }
    }

    request.user = {
      id: found.user.id,
      email: found.user.email,
      fullName: found.user.fullName,
      isPlatformAdmin: found.user.isPlatformAdmin,
      isActive: found.user.isActive,
      lastLoginAt: found.user.lastLoginAt,
      createdAt: found.user.createdAt,
    };

    request.session = {
      tokenHash: found.session.tokenHash,
      activeTenantId: found.session.activeTenantId,
      expiresAt: found.session.expiresAt,
    };

    if (found.tenant) {
      request.activeTenant = {
        id: found.tenant.id,
        slug: found.tenant.slug,
        displayName: found.tenant.displayName,
        status: found.tenant.status as TenantStatus,
        brandColor: found.tenant.brandColor,
      };
    }

    if (found.membership) {
      request.membership = {
        role: found.membership.role as Role,
      };
    } else if (found.user.isPlatformAdmin && found.tenant) {
      request.membership = {
        role: Roles.OWNER,
      };
    }
  });
};

export const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
  if (!request.user || !request.session) {
    reply.status(401).send({
      error: {
        code: ErrorCodes.UNAUTHORIZED,
        message: 'Authentication required',
      },
    });
  }
};

export const requirePlatformAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
  await requireAuth(request, reply);
  if (reply.sent) return;

  if (!request.user?.isPlatformAdmin || !request.user.isActive) {
    return reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Platform operator access required',
      },
    });
  }
};

export const requireActiveTenant = async (request: FastifyRequest, reply: FastifyReply) => {
  await requireAuth(request, reply);
  if (reply.sent) return;

  if (!request.activeTenant) {
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'No active tenant selected',
      },
    });
    return;
  }

  // Tenant suspension rule: Blocks access to this tenant without invalidating the user session
  if (request.activeTenant.status === 'suspended') {
    reply.status(403).send({
      error: {
        code: ErrorCodes.TENANT_SUSPENDED,
        message: 'This business account is currently suspended. Please contact support.',
      },
    });
  }
};

export const requireRole = (allowedRoles: Role[]) => {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await requireActiveTenant(request, reply);
    if (reply.sent) return;

    if (!request.membership || !allowedRoles.includes(request.membership.role)) {
      reply.status(403).send({
        error: {
          code: ErrorCodes.FORBIDDEN,
          message: 'Insufficient permissions for this action',
        },
      });
    }
  };
};

export default fp(authPlugin);
