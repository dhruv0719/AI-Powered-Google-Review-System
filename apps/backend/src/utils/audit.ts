import { adminAuditLogs } from '../drizzle/schema.js';

export interface RecordAdminAuditParams {
  actorUserId?: string | null;
  actorEmail: string;
  action: string;
  targetTenantId?: string | null;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

/**
 * Records an immutable operator audit event.
 * Never store passwords, session tokens, API keys, or raw customer review feedback in metadata.
 */
export async function recordAdminAuditLog(
  dbOrTx: any,
  params: RecordAdminAuditParams
): Promise<void> {
  await dbOrTx.insert(adminAuditLogs).values({
    actorUserId: params.actorUserId ?? null,
    actorEmail: params.actorEmail,
    action: params.action,
    targetTenantId: params.targetTenantId ?? null,
    targetEntityType: params.targetEntityType ?? null,
    targetEntityId: params.targetEntityId ?? null,
    metadata: params.metadata ?? null,
    ipAddress: params.ipAddress ?? null,
  });
}
