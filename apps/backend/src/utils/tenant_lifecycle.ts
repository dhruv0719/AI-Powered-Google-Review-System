import { eq, sql } from 'drizzle-orm';
import { tenants } from '../drizzle/schema.js';
import { recordAdminAuditLog } from './audit.js';

export interface LifecycleAuditActor {
  actorUserId: string;
  actorEmail: string;
  ipAddress?: string | null;
  reason?: string;
}

/**
 * Updates tenant lifecycle status atomically under canonical exclusive row lock:
 * Acquires SELECT id FROM tenants WHERE id = :tenantId FOR UPDATE before changing status.
 */
async function updateTenantLifecycleStatus(
  db: any,
  tenantId: string,
  targetStatus: 'active' | 'suspended',
  auditActor?: LifecycleAuditActor
): Promise<void> {
  await db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);

    await tx
      .update(tenants)
      .set({
        status: targetStatus,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, tenantId));

    if (auditActor) {
      await recordAdminAuditLog(tx, {
        actorUserId: auditActor.actorUserId,
        actorEmail: auditActor.actorEmail,
        action: targetStatus === 'suspended' ? 'TENANT_SUSPENDED' : 'TENANT_REACTIVATED',
        targetTenantId: tenantId,
        targetEntityType: 'tenant',
        targetEntityId: tenantId,
        metadata: auditActor.reason ? { reason: auditActor.reason } : null,
        ipAddress: auditActor.ipAddress ?? null,
      });
    }
  });
}

/**
 * Suspends a tenant with explicit canonical locking:
 * 1. Acquires conflicting row-level exclusive lock: SELECT id FROM tenants WHERE id = :tenantId FOR UPDATE
 * 2. Updates tenants.status = 'suspended'
 *
 * PostgreSQL Concurrency Guarantee:
 * Conflicting locks ensure mutual exclusion with customer feedback submissions and session issuance:
 * - Public feedback submissions acquire SELECT id FROM tenants WHERE id = :tenantId FOR SHARE.
 * - If suspension runs first, it holds FOR UPDATE. Feedback transactions block waiting for FOR SHARE.
 *   Once suspension commits, feedback unblocks, evaluates tenant.status === 'suspended',
 *   and immediately aborts with 403 TENANT_SUSPENDED. Feedback CANNOT commit after suspension commits!
 * - If feedback runs first, it holds FOR SHARE. Suspension blocks waiting for FOR UPDATE.
 *   Once feedback commits, suspension proceeds.
 */
export async function suspendTenant(
  db: any,
  tenantId: string,
  auditActor?: LifecycleAuditActor
): Promise<void> {
  await updateTenantLifecycleStatus(db, tenantId, 'suspended', auditActor);
}

/**
 * Reactivates a suspended tenant under the same canonical exclusive row lock.
 */
export async function reactivateTenant(
  db: any,
  tenantId: string,
  auditActor?: LifecycleAuditActor
): Promise<void> {
  await updateTenantLifecycleStatus(db, tenantId, 'active', auditActor);
}
