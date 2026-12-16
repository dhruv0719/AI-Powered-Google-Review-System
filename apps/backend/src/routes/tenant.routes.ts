import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import {
  locations,
  privateFeedback,
  qrCampaigns,
  services,
  subscriptions,
  tenantAiUsageMonthly,
  tenants,
} from '../drizzle/schema.js';
import {
  AdminTenantDTO,
  AdminTenantDetailDTO,
  AdminTenantListQuerySchema,
  AdminUsageQuerySchema,
  BrandVoice,
  BusinessAiProfileLimits,
  CampaignDTO,
  CampaignStatus,
  CreateTenantSchema,
  DEFAULT_BRAND_VOICE,
  DEFAULT_PREFERRED_LANGUAGE,
  ErrorCodes,
  LocationDTO,
  OnboardTenantSchema,
  ServiceDTO,
  SubscriptionDTO,
  SubscriptionStatus,
  TenantLifecycleActionSchema,
  TenantStatus,
  TenantUsageSummaryDTO,
  UpdateSubscriptionSchema,
  UpdateTenantSchema,
} from '@review-system/shared';
import { requirePlatformAdmin } from '../plugins/auth.js';
import { verifyOperatorTenant } from '../utils/tenant_auth.js';
import { reactivateTenant, suspendTenant } from '../utils/tenant_lifecycle.js';
import { recordAdminAuditLog } from '../utils/audit.js';
import { getEnv } from '../config/env.js';
import { getCurrentMonthKey } from '../ai/session_guard.js';
import { sanitizeAiProfileText } from '../ai/business_profile.js';
import { generateCampaignCode, getPublicCampaignUrl } from '../utils/qr.js';

function generateSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  const randomSuffix = Math.random().toString(36).substring(2, 6);
  return `${base || 'business'}-${randomSuffix}`;
}

function toAdminTenantDTO(
  tenant: typeof tenants.$inferSelect,
  summary?: AdminTenantDTO['summary']
): AdminTenantDTO {
  return {
    id: tenant.id,
    slug: tenant.slug,
    displayName: tenant.displayName,
    status: tenant.status as TenantStatus,
    brandColor: tenant.brandColor,
    businessCategory: tenant.businessCategory,
    businessDescription: tenant.businessDescription,
    brandVoice: tenant.brandVoice as BrandVoice,
    preferredLanguage: tenant.preferredLanguage,
    customAiInstructions: tenant.customAiInstructions,
    restrictedClaims: tenant.restrictedClaims,
    ownerContactName: tenant.ownerContactName,
    ownerContactEmail: tenant.ownerContactEmail,
    ownerContactPhone: tenant.ownerContactPhone,
    operatorNotes: tenant.operatorNotes,
    createdAt: tenant.createdAt.toISOString(),
    updatedAt: tenant.updatedAt.toISOString(),
    ...(summary ? { summary } : {}),
  };
}

function toSubscriptionDTO(
  sub: typeof subscriptions.$inferSelect | undefined,
  tenant: typeof tenants.$inferSelect,
  defaultQuota: number
): SubscriptionDTO {
  if (!sub) {
    return {
      tenantId: tenant.id,
      plan: 'pilot_free',
      status: 'active',
      aiMonthlyQuota: defaultQuota,
      billingNotes: null,
      amountInr: null,
      currentPeriodEnd: null,
      updatedAt: tenant.updatedAt.toISOString(),
    };
  }

  return {
    tenantId: sub.tenantId,
    plan: sub.plan,
    status: sub.status as SubscriptionStatus,
    aiMonthlyQuota: sub.aiMonthlyQuota,
    billingNotes: sub.billingNotes,
    amountInr: sub.amountInr,
    currentPeriodEnd: sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
    updatedAt: sub.updatedAt.toISOString(),
  };
}

function toLocationDTO(loc: typeof locations.$inferSelect, activeServiceCount?: number): LocationDTO {
  return {
    id: loc.id,
    tenantId: loc.tenantId,
    name: loc.name,
    address: loc.address,
    city: loc.city,
    state: loc.state,
    postalCode: loc.postalCode,
    phone: loc.phone,
    googleReviewUrl: loc.googleReviewUrl,
    isPrimary: loc.isPrimary,
    isActive: loc.isActive,
    createdAt: loc.createdAt.toISOString(),
    updatedAt: loc.updatedAt.toISOString(),
    ...(activeServiceCount !== undefined ? { activeServiceCount } : {}),
  };
}

export const tenantRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // All admin tenant management routes strictly require an active platform operator
  fastify.addHook('preHandler', requirePlatformAdmin);

  // 1. Business directory (searchable, status-filtered, paginated with operational metrics)
  fastify.get(
    '/',
    async (
      request: FastifyRequest<{
        Querystring: { search?: string; status?: string; page?: string | number; limit?: string | number };
      }>,
      reply: FastifyReply
    ) => {
      const queryParse = AdminTenantListQuerySchema.safeParse(request.query);
      if (!queryParse.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid business directory query parameters',
            details: queryParse.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const { search, status, page = 1, limit = 20 } = queryParse.data;
      const db = getDb();
      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;
      const monthKey = getCurrentMonthKey();

      const conditions = [];
      if (status && status !== 'all') {
        conditions.push(eq(tenants.status, status));
      }
      if (search && search.length > 0) {
        const pattern = `%${search.toLowerCase()}%`;
        conditions.push(
          sql`(lower(${tenants.displayName}) LIKE ${pattern} OR lower(${tenants.slug}) LIKE ${pattern})`
        );
      }
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRes] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants)
        .where(whereClause);

      const total = Number(countRes?.count ?? 0);
      const offset = (page - 1) * limit;

      const rows = await db
        .select()
        .from(tenants)
        .where(whereClause)
        .orderBy(asc(tenants.createdAt), asc(tenants.id))
        .limit(limit)
        .offset(offset);

      if (rows.length === 0) {
        return reply.status(200).send({
          tenants: [],
          pagination: { page, limit, total },
        });
      }

      const tenantIds = rows.map((t) => t.id);

      const [locCounts, campCounts, subRows, usageRows] = await Promise.all([
        db
          .select({
            tenantId: locations.tenantId,
            totalCount: sql<number>`count(*)::int`,
            activeCount: sql<number>`count(*) filter (where ${locations.isActive} = true)::int`,
          })
          .from(locations)
          .where(inArray(locations.tenantId, tenantIds))
          .groupBy(locations.tenantId),
        db
          .select({
            tenantId: qrCampaigns.tenantId,
            activeCount: sql<number>`count(*)::int`,
          })
          .from(qrCampaigns)
          .where(and(inArray(qrCampaigns.tenantId, tenantIds), eq(qrCampaigns.status, 'active')))
          .groupBy(qrCampaigns.tenantId),
        db
          .select()
          .from(subscriptions)
          .where(inArray(subscriptions.tenantId, tenantIds)),
        db
          .select()
          .from(tenantAiUsageMonthly)
          .where(
            and(
              inArray(tenantAiUsageMonthly.tenantId, tenantIds),
              eq(tenantAiUsageMonthly.monthKey, monthKey)
            )
          ),
      ]);

      const locMap = new Map(locCounts.map((r) => [r.tenantId, r]));
      const campMap = new Map(campCounts.map((r) => [r.tenantId, r]));
      const subMap = new Map(subRows.map((r) => [r.tenantId, r]));
      const usageMap = new Map(usageRows.map((r) => [r.tenantId, r]));

      const list: AdminTenantDTO[] = rows.map((t) => {
        const l = locMap.get(t.id);
        const c = campMap.get(t.id);
        const s = subMap.get(t.id);
        const u = usageMap.get(t.id);
        return toAdminTenantDTO(t, {
          locationCount: Number(l?.totalCount ?? 0),
          activeLocationCount: Number(l?.activeCount ?? 0),
          activeCampaignCount: Number(c?.activeCount ?? 0),
          plan: s?.plan ?? 'pilot_free',
          subscriptionStatus: (s?.status as SubscriptionStatus) ?? 'active',
          aiMonthlyQuota: s?.aiMonthlyQuota ?? defaultQuota,
          currentMonthDraftsGenerated: u?.draftsGenerated ?? 0,
          currentMonthSessionsCreated: u?.sessionsCreated ?? 0,
        });
      });

      return reply.status(200).send({
        tenants: list,
        pagination: { page, limit, total },
      });
    }
  );

  // 2. Create a managed business (brandColor-only; rejects arbitrary logoUrl)
  fastify.post('/', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = CreateTenantSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'Invalid tenant data',
          details: parseResult.error.issues.map((i) => ({
            field: i.path.join('.'),
            issue: i.message,
          })),
        },
      });
    }

    const data = parseResult.data;
    const db = getDb();
    const env = getEnv();
    const slug = data.slug || generateSlug(data.displayName);
    const aiMonthlyQuota = data.aiMonthlyQuota ?? env.DEFAULT_TENANT_AI_MONTHLY_QUOTA;
    const plan = data.plan ?? 'pilot_free';

    if (data.slug) {
      const [existingSlug] = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.slug, data.slug))
        .limit(1);

      if (existingSlug) {
        return reply.status(409).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'A business with this slug already exists',
          },
        });
      }
    }

    const createdTenant = await db.transaction(async (tx) => {
      const [newTenant] = await tx
        .insert(tenants)
        .values({
          displayName: data.displayName,
          slug,
          brandColor: data.brandColor || '#2563EB',
          businessCategory: sanitizeAiProfileText(
            data.businessCategory,
            BusinessAiProfileLimits.CATEGORY
          ),
          businessDescription: sanitizeAiProfileText(
            data.businessDescription,
            BusinessAiProfileLimits.DESCRIPTION
          ),
          brandVoice: data.brandVoice ?? DEFAULT_BRAND_VOICE,
          preferredLanguage: data.preferredLanguage ?? DEFAULT_PREFERRED_LANGUAGE,
          customAiInstructions: sanitizeAiProfileText(
            data.customAiInstructions,
            BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS
          ),
          restrictedClaims: sanitizeAiProfileText(
            data.restrictedClaims,
            BusinessAiProfileLimits.RESTRICTED_CLAIMS
          ),
          ownerContactName: data.ownerContactName ?? null,
          ownerContactEmail: data.ownerContactEmail ?? null,
          ownerContactPhone: data.ownerContactPhone ?? null,
          operatorNotes: data.operatorNotes ?? null,
          status: 'active',
        })
        .returning();

      await tx.insert(subscriptions).values({
        tenantId: newTenant!.id,
        plan,
        status: 'active',
        aiMonthlyQuota,
      });

      await recordAdminAuditLog(tx, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        action: 'tenant.created',
        targetTenantId: newTenant!.id,
        targetEntityType: 'tenant',
        targetEntityId: newTenant!.id,
        metadata: { slug: newTenant!.slug, plan, aiMonthlyQuota },
        ipAddress: request.clientIp ?? request.ip ?? null,
      });

      return newTenant!;
    });

    return reply.status(201).send(toAdminTenantDTO(createdTenant));
  });

  // 3. Atomic Business Onboarding (tenant + subscription + primary location + services + optional QR)
  fastify.post('/onboard', async (request: FastifyRequest, reply: FastifyReply) => {
    const parseResult = OnboardTenantSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'Invalid business onboarding payload',
          details: parseResult.error.issues.map((i) => ({
            field: i.path.join('.'),
            issue: i.message,
          })),
        },
      });
    }

    const { business, primaryLocation, services: serviceInputs, campaign } = parseResult.data;

    if (campaign && (!primaryLocation.googleReviewUrl || primaryLocation.googleReviewUrl.trim() === '')) {
      return reply.status(400).send({
        error: {
          code: ErrorCodes.GOOGLE_REVIEW_URL_REQUIRED,
          message:
            'A valid Google Review URL must be configured on the primary location before creating an initial QR campaign.',
        },
      });
    }

    const db = getDb();
    const env = getEnv();
    const slug = business.slug || generateSlug(business.displayName);
    const aiMonthlyQuota = business.aiMonthlyQuota ?? env.DEFAULT_TENANT_AI_MONTHLY_QUOTA;
    const plan = business.plan ?? 'pilot_free';

    if (business.slug) {
      const [existingSlug] = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.slug, business.slug))
        .limit(1);

      if (existingSlug) {
        return reply.status(409).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'A business with this slug already exists',
          },
        });
      }
    }

    const onboarded = await db.transaction(async (tx) => {
      const [newTenant] = await tx
        .insert(tenants)
        .values({
          displayName: business.displayName,
          slug,
          brandColor: business.brandColor || '#2563EB',
          businessCategory: sanitizeAiProfileText(
            business.businessCategory,
            BusinessAiProfileLimits.CATEGORY
          ),
          businessDescription: sanitizeAiProfileText(
            business.businessDescription,
            BusinessAiProfileLimits.DESCRIPTION
          ),
          brandVoice: business.brandVoice ?? DEFAULT_BRAND_VOICE,
          preferredLanguage: business.preferredLanguage ?? DEFAULT_PREFERRED_LANGUAGE,
          customAiInstructions: sanitizeAiProfileText(
            business.customAiInstructions,
            BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS
          ),
          restrictedClaims: sanitizeAiProfileText(
            business.restrictedClaims,
            BusinessAiProfileLimits.RESTRICTED_CLAIMS
          ),
          ownerContactName: business.ownerContactName ?? null,
          ownerContactEmail: business.ownerContactEmail ?? null,
          ownerContactPhone: business.ownerContactPhone ?? null,
          operatorNotes: business.operatorNotes ?? null,
          status: 'active',
        })
        .returning();

      const [newSubscription] = await tx
        .insert(subscriptions)
        .values({
          tenantId: newTenant!.id,
          plan,
          status: 'active',
          aiMonthlyQuota,
        })
        .returning();

      const [newLocation] = await tx
        .insert(locations)
        .values({
          tenantId: newTenant!.id,
          name: primaryLocation.name,
          address: primaryLocation.address || null,
          city: primaryLocation.city || null,
          state: primaryLocation.state || null,
          postalCode: primaryLocation.postalCode || null,
          phone: primaryLocation.phone || null,
          googleReviewUrl: primaryLocation.googleReviewUrl || null,
          isPrimary: true,
          isActive: true,
        })
        .returning();

      const createdServices: Array<typeof services.$inferSelect> = [];
      for (const svc of serviceInputs) {
        const [newService] = await tx
          .insert(services)
          .values({
            tenantId: newTenant!.id,
            locationId: newLocation!.id,
            name: svc.name,
            description: svc.description || null,
            displayOrder: svc.displayOrder ?? 0,
            isActive: true,
          })
          .returning();
        createdServices.push(newService!);
      }

      let createdCampaign: typeof qrCampaigns.$inferSelect | null = null;
      if (campaign) {
        const [camp] = await tx
          .insert(qrCampaigns)
          .values({
            tenantId: newTenant!.id,
            locationId: newLocation!.id,
            name: campaign.name,
            code: generateCampaignCode(),
            status: 'active',
          })
          .returning();
        createdCampaign = camp!;
      }

      await recordAdminAuditLog(tx, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        action: 'tenant.onboarded',
        targetTenantId: newTenant!.id,
        targetEntityType: 'tenant',
        targetEntityId: newTenant!.id,
        metadata: {
          slug: newTenant!.slug,
          locationId: newLocation!.id,
          serviceCount: createdServices.length,
          hasInitialCampaign: Boolean(createdCampaign),
          plan,
          aiMonthlyQuota,
        },
        ipAddress: request.clientIp ?? request.ip ?? null,
      });

      return {
        tenant: newTenant!,
        subscription: newSubscription!,
        location: newLocation!,
        services: createdServices,
        campaign: createdCampaign,
      };
    });

    const serviceDTOs: ServiceDTO[] = onboarded.services.map((s) => ({
      id: s.id,
      tenantId: s.tenantId,
      locationId: s.locationId,
      name: s.name,
      description: s.description,
      displayOrder: s.displayOrder,
      isActive: s.isActive,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }));

    const campaignDTO: CampaignDTO | null = onboarded.campaign
      ? {
          id: onboarded.campaign.id,
          tenantId: onboarded.campaign.tenantId,
          locationId: onboarded.campaign.locationId,
          name: onboarded.campaign.name,
          code: onboarded.campaign.code,
          publicUrl: getPublicCampaignUrl(onboarded.campaign.code),
          status: onboarded.campaign.status as CampaignStatus,
          createdAt: onboarded.campaign.createdAt.toISOString(),
          updatedAt: onboarded.campaign.updatedAt.toISOString(),
        }
      : null;

    return reply.status(201).send({
      tenant: toAdminTenantDTO(onboarded.tenant),
      subscription: toSubscriptionDTO(onboarded.subscription, onboarded.tenant, aiMonthlyQuota),
      primaryLocation: toLocationDTO(onboarded.location, serviceDTOs.length),
      services: serviceDTOs,
      campaign: campaignDTO,
    });
  });

  // 4. Get full business detail (allowed on active and suspended tenants)
  fastify.get(
    '/:tenantId',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;
      const monthKey = getCurrentMonthKey();

      const [[sub], [usage], [locStats], [campStats], [fbStats]] = await Promise.all([
        db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)).limit(1),
        db
          .select()
          .from(tenantAiUsageMonthly)
          .where(
            and(
              eq(tenantAiUsageMonthly.tenantId, tenantId),
              eq(tenantAiUsageMonthly.monthKey, monthKey)
            )
          )
          .limit(1),
        db
          .select({
            total: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${locations.isActive} = true)::int`,
          })
          .from(locations)
          .where(eq(locations.tenantId, tenantId)),
        db
          .select({
            active: sql<number>`count(*) filter (where ${qrCampaigns.status} = 'active')::int`,
          })
          .from(qrCampaigns)
          .where(eq(qrCampaigns.tenantId, tenantId)),
        db
          .select({
            total: sql<number>`count(*)::int`,
          })
          .from(privateFeedback)
          .where(eq(privateFeedback.tenantId, tenantId)),
      ]);

      const subscriptionDTO = toSubscriptionDTO(sub, record.tenant, defaultQuota);
      const usageDTO: TenantUsageSummaryDTO = {
        tenantId,
        monthKey,
        draftsGenerated: usage?.draftsGenerated ?? 0,
        insufficientContextCount: usage?.insufficientContextCount ?? 0,
        guardrailRejectedCount: usage?.guardrailRejectedCount ?? 0,
        quotaBlockedCount: usage?.quotaBlockedCount ?? 0,
        sessionsCreated: usage?.sessionsCreated ?? 0,
        aiMonthlyQuota: subscriptionDTO.aiMonthlyQuota,
        updatedAt: (usage?.updatedAt ?? record.tenant.updatedAt).toISOString(),
      };

      const detail: AdminTenantDetailDTO = {
        tenant: toAdminTenantDTO(record.tenant),
        subscription: subscriptionDTO,
        usage: usageDTO,
        stats: {
          locationCount: Number(locStats?.total ?? 0),
          activeLocationCount: Number(locStats?.active ?? 0),
          activeCampaignCount: Number(campStats?.active ?? 0),
          historicalFeedbackCount: Number(fbStats?.total ?? 0),
        },
      };

      return reply.status(200).send(detail);
    }
  );

  // 5. Update business profile & operator CRM fields (brandColor-only branding)
  fastify.patch(
    '/:tenantId',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const parseResult = UpdateTenantSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid tenant update payload',
            details: parseResult.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const data = parseResult.data;
      const updateFields: Record<string, unknown> = {
        updatedAt: new Date(),
      };
      const changedKeys: string[] = [];

      if (data.displayName !== undefined) {
        updateFields.displayName = data.displayName;
        changedKeys.push('displayName');
      }
      if (data.brandColor !== undefined) {
        updateFields.brandColor = data.brandColor;
        changedKeys.push('brandColor');
      }
      if (data.businessCategory !== undefined) {
        updateFields.businessCategory = sanitizeAiProfileText(
          data.businessCategory,
          BusinessAiProfileLimits.CATEGORY
        );
        changedKeys.push('businessCategory');
      }
      if (data.businessDescription !== undefined) {
        updateFields.businessDescription = sanitizeAiProfileText(
          data.businessDescription,
          BusinessAiProfileLimits.DESCRIPTION
        );
        changedKeys.push('businessDescription');
      }
      if (data.brandVoice !== undefined) {
        updateFields.brandVoice = data.brandVoice;
        changedKeys.push('brandVoice');
      }
      if (data.preferredLanguage !== undefined) {
        updateFields.preferredLanguage = data.preferredLanguage;
        changedKeys.push('preferredLanguage');
      }
      if (data.customAiInstructions !== undefined) {
        updateFields.customAiInstructions = sanitizeAiProfileText(
          data.customAiInstructions,
          BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS
        );
        changedKeys.push('customAiInstructions');
      }
      if (data.restrictedClaims !== undefined) {
        updateFields.restrictedClaims = sanitizeAiProfileText(
          data.restrictedClaims,
          BusinessAiProfileLimits.RESTRICTED_CLAIMS
        );
        changedKeys.push('restrictedClaims');
      }
      if (data.ownerContactName !== undefined) {
        updateFields.ownerContactName = data.ownerContactName;
        changedKeys.push('ownerContactName');
      }
      if (data.ownerContactEmail !== undefined) {
        updateFields.ownerContactEmail = data.ownerContactEmail;
        changedKeys.push('ownerContactEmail');
      }
      if (data.ownerContactPhone !== undefined) {
        updateFields.ownerContactPhone = data.ownerContactPhone;
        changedKeys.push('ownerContactPhone');
      }
      if (data.operatorNotes !== undefined) {
        updateFields.operatorNotes = data.operatorNotes;
        changedKeys.push('operatorNotes');
      }

      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(tenants)
          .set(updateFields)
          .where(eq(tenants.id, tenantId))
          .returning();

        await recordAdminAuditLog(tx, {
          actorUserId: request.user!.id,
          actorEmail: request.user!.email,
          action: 'tenant.updated',
          targetTenantId: tenantId,
          targetEntityType: 'tenant',
          targetEntityId: tenantId,
          metadata: { updatedFields: changedKeys },
          ipAddress: request.clientIp ?? request.ip ?? null,
        });

        return row!;
      });

      return reply.status(200).send(toAdminTenantDTO(updated));
    }
  );

  // 6. Suspend business (canonical FOR UPDATE row lock + audit log)
  fastify.post(
    '/:tenantId/suspend',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const parseResult = TenantLifecycleActionSchema.safeParse(request.body ?? {});
      if (!parseResult.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid suspend request payload',
            details: parseResult.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      await suspendTenant(db, tenantId, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        ipAddress: request.clientIp ?? request.ip ?? null,
        reason: parseResult.data.reason,
      });

      const [updated] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      return reply.status(200).send(toAdminTenantDTO(updated!));
    }
  );

  // 7. Reactivate business (canonical FOR UPDATE row lock + audit log)
  fastify.post(
    '/:tenantId/reactivate',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const parseResult = TenantLifecycleActionSchema.safeParse(request.body ?? {});
      if (!parseResult.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid reactivate request payload',
            details: parseResult.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      await reactivateTenant(db, tenantId, {
        actorUserId: request.user!.id,
        actorEmail: request.user!.email,
        ipAddress: request.clientIp ?? request.ip ?? null,
        reason: parseResult.data.reason,
      });

      const [updated] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      return reply.status(200).send(toAdminTenantDTO(updated!));
    }
  );

  // 8. Get subscription & AI monthly quota configuration
  fastify.get(
    '/:tenantId/subscription',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;
      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.tenantId, tenantId))
        .limit(1);

      return reply.status(200).send(toSubscriptionDTO(sub, record.tenant, defaultQuota));
    }
  );

  // 9. Update subscription plan, status, or configurable monthly AI quota
  fastify.patch(
    '/:tenantId/subscription',
    async (request: FastifyRequest<{ Params: { tenantId: string } }>, reply: FastifyReply) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

      const parseResult = UpdateSubscriptionSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          error: {
            code: ErrorCodes.VALIDATION_ERROR,
            message: 'Invalid subscription update payload',
            details: parseResult.error.issues.map((i) => ({
              field: i.path.join('.'),
              issue: i.message,
            })),
          },
        });
      }

      const data = parseResult.data;
      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;

      const updatedSub = await db.transaction(async (tx) => {
        // Strict lock hierarchy: tenants FOR UPDATE before mutating subscriptions
        await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);

        const [existing] = await tx
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.tenantId, tenantId))
          .limit(1);

        const now = new Date();
        const nextValues = {
          plan: data.plan ?? existing?.plan ?? 'pilot_free',
          status: data.status ?? existing?.status ?? 'active',
          aiMonthlyQuota: data.aiMonthlyQuota ?? existing?.aiMonthlyQuota ?? defaultQuota,
          amountInr: data.amountInr !== undefined ? data.amountInr : (existing?.amountInr ?? null),
          billingNotes:
            data.billingNotes !== undefined ? data.billingNotes : (existing?.billingNotes ?? null),
          currentPeriodEnd:
            data.currentPeriodEnd !== undefined
              ? data.currentPeriodEnd
                ? new Date(data.currentPeriodEnd)
                : null
              : (existing?.currentPeriodEnd ?? null),
          updatedAt: now,
        };

        let saved: typeof subscriptions.$inferSelect;
        if (existing) {
          const [row] = await tx
            .update(subscriptions)
            .set(nextValues)
            .where(eq(subscriptions.tenantId, tenantId))
            .returning();
          saved = row!;
        } else {
          const [row] = await tx
            .insert(subscriptions)
            .values({
              tenantId,
              ...nextValues,
            })
            .returning();
          saved = row!;
        }

        await recordAdminAuditLog(tx, {
          actorUserId: request.user!.id,
          actorEmail: request.user!.email,
          action: 'subscription.updated',
          targetTenantId: tenantId,
          targetEntityType: 'subscription',
          targetEntityId: saved.id,
          metadata: {
            plan: saved.plan,
            status: saved.status,
            aiMonthlyQuota: saved.aiMonthlyQuota,
          },
          ipAddress: request.clientIp ?? request.ip ?? null,
        });

        return saved;
      });

      return reply.status(200).send(toSubscriptionDTO(updatedSub, record.tenant, defaultQuota));
    }
  );

  // 10. Per-business monthly AI usage & quota view
  fastify.get(
    '/:tenantId/usage',
    async (
      request: FastifyRequest<{ Params: { tenantId: string }; Querystring: { monthKey?: string } }>,
      reply: FastifyReply
    ) => {
      const { tenantId } = request.params;
      const db = getDb();
      const userId = request.user!.id;

      const record = await verifyOperatorTenant(db, userId, tenantId, reply);
      if (!record) return;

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
      const defaultQuota = getEnv().DEFAULT_TENANT_AI_MONTHLY_QUOTA;

      const [[sub], [usage]] = await Promise.all([
        db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)).limit(1),
        db
          .select()
          .from(tenantAiUsageMonthly)
          .where(
            and(
              eq(tenantAiUsageMonthly.tenantId, tenantId),
              eq(tenantAiUsageMonthly.monthKey, monthKey)
            )
          )
          .limit(1),
      ]);

      const dto: TenantUsageSummaryDTO = {
        tenantId,
        monthKey,
        draftsGenerated: usage?.draftsGenerated ?? 0,
        insufficientContextCount: usage?.insufficientContextCount ?? 0,
        guardrailRejectedCount: usage?.guardrailRejectedCount ?? 0,
        quotaBlockedCount: usage?.quotaBlockedCount ?? 0,
        sessionsCreated: usage?.sessionsCreated ?? 0,
        aiMonthlyQuota: sub?.aiMonthlyQuota ?? defaultQuota,
        updatedAt: (usage?.updatedAt ?? record.tenant.updatedAt).toISOString(),
      };

      return reply.status(200).send(dto);
    }
  );
};
