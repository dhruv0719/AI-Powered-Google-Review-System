import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  adminAuditLogs,
  locations,
  qrCampaigns,
  subscriptions,
  tenantAiUsageMonthly,
  tenants,
} from '../drizzle/schema.js';
import { requirePlatformAdmin } from '../plugins/auth.js';
import { getCurrentMonthKey } from '../ai/session_guard.js';
import { getEnv } from '../config/env.js';
import {
  AdminAuditLogDTO,
  AdminAuditLogQuerySchema,
  AdminPlatformOverviewDTO,
  AdminUsageQuerySchema,
  ErrorCodes,
  TenantUsageSummaryDTO,
} from '@review-system/shared';

export const adminRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requirePlatformAdmin);

  // 1. Platform Overview Summary
  fastify.get('/overview', async (_request: FastifyRequest, reply: FastifyReply) => {
    const db = getDb();
    const monthKey = getCurrentMonthKey();

    const tenantCounts = await db
      .select({
        status: tenants.status,
        count: sql<number>`count(*)::int`,
      })
      .from(tenants)
      .groupBy(tenants.status);

    let totalBusinesses = 0;
    let activeBusinesses = 0;
    let suspendedBusinesses = 0;
    let canceledBusinesses = 0;

    for (const row of tenantCounts) {
      const c = Number(row.count || 0);
      totalBusinesses += c;
      if (row.status === 'active') activeBusinesses = c;
      else if (row.status === 'suspended') suspendedBusinesses = c;
      else if (row.status === 'canceled') canceledBusinesses = c;
    }

    const [locCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(locations);

    const [activeCampCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(qrCampaigns)
      .where(eq(qrCampaigns.status, 'active'));

    const [usageAgg] = await db
      .select({
        drafts: sql<number>`coalesce(sum(${tenantAiUsageMonthly.draftsGenerated}), 0)::int`,
        sessions: sql<number>`coalesce(sum(${tenantAiUsageMonthly.sessionsCreated}), 0)::int`,
        blocked: sql<number>`coalesce(sum(${tenantAiUsageMonthly.quotaBlockedCount}), 0)::int`,
      })
      .from(tenantAiUsageMonthly)
      .where(eq(tenantAiUsageMonthly.monthKey, monthKey));

    const [auditCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(adminAuditLogs);

    const overview: AdminPlatformOverviewDTO = {
      totalBusinesses,
      activeBusinesses,
      suspendedBusinesses,
      canceledBusinesses,
      totalLocations: Number(locCount?.count ?? 0),
      activeCampaigns: Number(activeCampCount?.count ?? 0),
      currentMonthKey: monthKey,
      currentMonthDraftsGenerated: Number(usageAgg?.drafts ?? 0),
      currentMonthSessionsCreated: Number(usageAgg?.sessions ?? 0),
      currentMonthQuotaBlockedCount: Number(usageAgg?.blocked ?? 0),
      totalAuditEvents: Number(auditCount?.count ?? 0),
    };

    return reply.status(200).send(overview);
  });

  // 2. Cross-tenant monthly AI usage summary
  fastify.get(
    '/usage',
    async (
      request: FastifyRequest<{ Querystring: { monthKey?: string } }>,
      reply: FastifyReply
    ) => {
      const queryParse = AdminUsageQuerySchema.safeParse(request.query);
      if (!queryParse.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid usage query parameters',
            details: queryParse.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const monthKey = queryParse.data.monthKey ?? getCurrentMonthKey();
      const db = getDb();
      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;

      const rows = await db
        .select({
          tenantId: tenants.id,
          tenantUpdatedAt: tenants.updatedAt,
          aiMonthlyQuota: subscriptions.aiMonthlyQuota,
          usage: tenantAiUsageMonthly,
        })
        .from(tenants)
        .leftJoin(subscriptions, eq(subscriptions.tenantId, tenants.id))
        .leftJoin(
          tenantAiUsageMonthly,
          and(
            eq(tenantAiUsageMonthly.tenantId, tenants.id),
            eq(tenantAiUsageMonthly.monthKey, monthKey)
          )
        )
        .orderBy(asc(tenants.createdAt));

      const summaries: TenantUsageSummaryDTO[] = rows.map((r) => ({
        tenantId: r.tenantId,
        monthKey,
        draftsGenerated: r.usage?.draftsGenerated ?? 0,
        insufficientContextCount: r.usage?.insufficientContextCount ?? 0,
        guardrailRejectedCount: r.usage?.guardrailRejectedCount ?? 0,
        quotaBlockedCount: r.usage?.quotaBlockedCount ?? 0,
        sessionsCreated: r.usage?.sessionsCreated ?? 0,
        aiMonthlyQuota: r.aiMonthlyQuota ?? defaultQuota,
        updatedAt: (r.usage?.updatedAt ?? r.tenantUpdatedAt).toISOString(),
      }));

      return reply.status(200).send({
        monthKey,
        tenants: summaries,
      });
    }
  );

  // 3. Operator audit logs query (read-only, paginated)
  fastify.get(
    '/audit-logs',
    async (
      request: FastifyRequest<{
        Querystring: { tenantId?: string; action?: string; page?: string | number; limit?: string | number };
      }>,
      reply: FastifyReply
    ) => {
      const queryParse = AdminAuditLogQuerySchema.safeParse(request.query);
      if (!queryParse.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid audit log query parameters',
            details: queryParse.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const { tenantId, action, page = 1, limit = 25 } = queryParse.data;
      const db = getDb();

      const conditions = [];
      if (tenantId) {
        conditions.push(eq(adminAuditLogs.targetTenantId, tenantId));
      }
      if (action) {
        conditions.push(eq(adminAuditLogs.action, action));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRes] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(adminAuditLogs)
        .where(whereClause);

      const total = Number(countRes?.count ?? 0);
      const offset = (page - 1) * limit;

      const rows = await db
        .select()
        .from(adminAuditLogs)
        .where(whereClause)
        .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
        .limit(limit)
        .offset(offset);

      const logs: AdminAuditLogDTO[] = rows.map((r) => ({
        id: r.id,
        actorUserId: r.actorUserId,
        actorEmail: r.actorEmail,
        action: r.action,
        targetTenantId: r.targetTenantId,
        targetEntityType: r.targetEntityType,
        targetEntityId: r.targetEntityId,
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
        ipAddress: r.ipAddress,
        createdAt: r.createdAt.toISOString(),
      }));

      return reply.status(200).send({
        logs,
        pagination: { page, limit, total },
      });
    }
  );
};
