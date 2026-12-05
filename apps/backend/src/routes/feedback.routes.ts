import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { eq, and, desc, sql, inArray } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  privateFeedback,
  privateFeedbackServices,
} from '../drizzle/schema.js';
import {
  FeedbackQuerySchema,
  ErrorCodes,
  FeedbackListResponseDTO,
  PrivateFeedbackDTO,
  FeedbackStatus,
} from '@review-system/shared';
import { requirePlatformAdmin } from '../plugins/auth.js';
import { verifyOperatorTenant } from '../utils/tenant_auth.js';

/**
 * Historical Private Feedback Routes (STRICTLY READ-ONLY).
 * Write endpoints are retired; existing records remain preserved and queryable by the operator.
 */
export const feedbackRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requirePlatformAdmin);

  // List historical private feedback for tenant (paginated, with location and status filters)
  fastify.get(
    '/:tenantId/feedback',
    async (
      request: FastifyRequest<{
        Params: { tenantId: string };
        Querystring: {
          locationId?: string;
          status?: 'new' | 'reviewed' | 'archived' | 'all';
          page?: string | number;
          limit?: string | number;
        };
      }>,
      reply: FastifyReply
    ) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const operatorCtx = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!operatorCtx) return;

      const queryParse = FeedbackQuerySchema.safeParse(request.query);
      if (!queryParse.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid feedback query parameters',
            details: queryParse.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const { locationId, status, page = 1, limit = 20 } = queryParse.data;

      const conditions = [eq(privateFeedback.tenantId, tenantId)];

      if (locationId) {
        conditions.push(eq(privateFeedback.locationId, locationId));
      }

      if (status && status !== 'all') {
        conditions.push(eq(privateFeedback.status, status));
      }

      const whereClause = and(...conditions);

      const [countResult] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(privateFeedback)
        .where(whereClause);

      const total = countResult?.count || 0;
      const offset = (page - 1) * limit;

      const rows = await db
        .select()
        .from(privateFeedback)
        .where(whereClause)
        .orderBy(desc(privateFeedback.createdAt), desc(privateFeedback.id))
        .limit(limit)
        .offset(offset);

      if (rows.length === 0) {
        const response: FeedbackListResponseDTO = {
          feedback: [],
          pagination: { page, limit, total },
        };
        return reply.status(200).send(response);
      }

      const feedbackIds = rows.map((r) => r.id);
      const serviceRows = await db
        .select({
          feedbackId: privateFeedbackServices.feedbackId,
          serviceId: privateFeedbackServices.serviceId,
          serviceName: privateFeedbackServices.serviceNameSnapshot,
        })
        .from(privateFeedbackServices)
        .where(inArray(privateFeedbackServices.feedbackId, feedbackIds));

      const serviceMap: Record<string, Array<{ serviceId: string; name: string }>> = {};
      for (const s of serviceRows) {
        if (!serviceMap[s.feedbackId]) {
          serviceMap[s.feedbackId] = [];
        }
        serviceMap[s.feedbackId].push({
          serviceId: s.serviceId,
          name: s.serviceName,
        });
      }

      const feedbackDtos: PrivateFeedbackDTO[] = rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        locationId: r.locationId,
        campaignId: r.campaignId,
        rating: r.rating,
        feedbackText: r.feedbackText,
        customerContact: r.customerContact,
        consentGiven: r.consentGiven,
        consentAt: r.consentAt.toISOString(),
        consentVersion: r.consentVersion,
        status: r.status as FeedbackStatus,
        services: serviceMap[r.id] || [],
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));

      const response: FeedbackListResponseDTO = {
        feedback: feedbackDtos,
        pagination: {
          page,
          limit,
          total,
        },
      };

      return reply.status(200).send(response);
    }
  );
};
