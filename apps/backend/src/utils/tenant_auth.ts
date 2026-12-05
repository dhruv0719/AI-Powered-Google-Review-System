import { FastifyReply } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { users, tenants, tenantMemberships, locations } from '../drizzle/schema.js';
import { ErrorCodes, Role, Roles } from '@review-system/shared';

export interface TenantOwnerContext {
  tenant: typeof tenants.$inferSelect;
  role: Role;
  membership: typeof tenantMemberships.$inferSelect | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(val: string | undefined | null): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val);
}

async function resolveActorAndTenant(
  db: any,
  userId: string,
  tenantId: string,
  reply: FastifyReply,
  options: { allowSuspended: boolean }
): Promise<TenantOwnerContext | null> {
  const [actor] = await db
    .select({
      id: users.id,
      isPlatformAdmin: users.isPlatformAdmin,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!actor || !actor.isPlatformAdmin || !actor.isActive) {
    reply.status(403).send({
      error: {
        code: ErrorCodes.FORBIDDEN,
        message: 'Platform operator access required',
      },
    });
    return null;
  }

  if (!isValidUuid(tenantId)) {
    reply.status(404).send({
      error: {
        code: ErrorCodes.TENANT_NOT_FOUND,
        message: 'Tenant not found or access denied',
      },
    });
    return null;
  }

  const [record] = await db
    .select({
      tenant: tenants,
      membership: tenantMemberships,
    })
    .from(tenants)
    .leftJoin(
      tenantMemberships,
      and(eq(tenantMemberships.tenantId, tenants.id), eq(tenantMemberships.userId, userId))
    )
    .where(eq(tenants.id, tenantId))
    .limit(1);

  if (!record) {
    reply.status(404).send({
      error: {
        code: ErrorCodes.TENANT_NOT_FOUND,
        message: 'Tenant not found or access denied',
      },
    });
    return null;
  }

  if (!options.allowSuspended && record.tenant.status === 'suspended') {
    reply.status(403).send({
      error: {
        code: ErrorCodes.TENANT_SUSPENDED,
        message: 'This tenant business is suspended',
      },
    });
    return null;
  }

  return {
    tenant: record.tenant,
    role: (record.membership?.role as Role | undefined) ?? Roles.OWNER,
    membership: record.membership ?? null,
  };
}

/**
 * Validates that the acting platform operator can access a target tenant for active-only flows.
 * - Non-operator / inactive user: 403 FORBIDDEN (fail closed).
 * - Non-existent tenant: 404 TENANT_NOT_FOUND.
 * - Suspended tenant: 403 TENANT_SUSPENDED.
 */
export async function verifyTenantOwner(
  db: any,
  userId: string,
  tenantId: string,
  reply: FastifyReply
): Promise<TenantOwnerContext | null> {
  return resolveActorAndTenant(db, userId, tenantId, reply, { allowSuspended: false });
}

/**
 * Validates that an active platform operator is managing an existing tenant.
 * Allows suspended/canceled businesses so the sole operator can inspect and reactivate them.
 * Public customer access stays strictly blocked for suspended businesses.
 */
export async function verifyOperatorTenant(
  db: any,
  userId: string,
  tenantId: string,
  reply: FastifyReply
): Promise<TenantOwnerContext | null> {
  return resolveActorAndTenant(db, userId, tenantId, reply, { allowSuspended: true });
}

async function resolveLocationWithContext(
  context: TenantOwnerContext | null,
  db: any,
  tenantId: string,
  locationId: string,
  reply: FastifyReply
): Promise<TenantOwnerContext | null> {
  if (!context) return null;

  if (!isValidUuid(locationId)) {
    reply.status(404).send({
      error: {
        code: ErrorCodes.LOCATION_NOT_FOUND,
        message: 'Location not found or does not belong to this business',
      },
    });
    return null;
  }

  const [loc] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.id, locationId), eq(locations.tenantId, tenantId)))
    .limit(1);

  if (!loc) {
    reply.status(404).send({
      error: {
        code: ErrorCodes.LOCATION_NOT_FOUND,
        message: 'Location not found or does not belong to this business',
      },
    });
    return null;
  }

  return context;
}

/**
 * Validates active-tenant ownership and that the location belongs to that tenant.
 */
export async function verifyLocationOwnership(
  db: any,
  userId: string,
  tenantId: string,
  locationId: string,
  reply: FastifyReply
): Promise<TenantOwnerContext | null> {
  const ctx = await verifyTenantOwner(db, userId, tenantId, reply);
  return resolveLocationWithContext(ctx, db, tenantId, locationId, reply);
}

/**
 * Validates platform operator authorization for a managed tenant (including suspended tenants)
 * and confirms the target location belongs to that tenant.
 */
export async function verifyOperatorLocation(
  db: any,
  userId: string,
  tenantId: string,
  locationId: string,
  reply: FastifyReply
): Promise<TenantOwnerContext | null> {
  const ctx = await verifyOperatorTenant(db, userId, tenantId, reply);
  return resolveLocationWithContext(ctx, db, tenantId, locationId, reply);
}
