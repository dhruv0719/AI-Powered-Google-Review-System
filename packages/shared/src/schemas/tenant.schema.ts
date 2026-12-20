import { z } from 'zod';
import { CreateLocationSchema } from './location.schema.js';
import { CreateServiceSchema } from './service.schema.js';
import { CreateCampaignSchema } from './campaign.schema.js';
import { LanguageTagSchema } from './language.schema.js';
import {
  BrandVoices,
  BusinessAiProfileLimits,
} from '../constants/index.js';
import {
  countUnicodeCodePoints,
  normalizeAiProfileText,
} from '../utils/ai_profile.js';

export const TenantPlanEnum = z.enum(['pilot_free', 'managed_basic', 'managed_pro', 'custom']);
export const SubscriptionStatusEnum = z.enum(['trialing', 'active', 'past_due', 'suspended']);

/**
 * Business-facing brand voice key. Values must stay in sync with BrandVoices.
 */
export const BrandVoiceEnum = z.enum([
  BrandVoices.FRIENDLY_PROFESSIONAL,
  BrandVoices.PROFESSIONAL,
  BrandVoices.FRIENDLY,
  BrandVoices.PREMIUM,
  BrandVoices.CASUAL,
  BrandVoices.WARM_CASUAL,
]);

/**
 * Canonical preferred-language code (e.g. en, hi, gu, hi-latn).
 * Lowercased to keep prompt context deterministic.
 */
export const PreferredLanguageSchema = LanguageTagSchema;

/**
 * Normalizes profile text (NFC, control/invisible-char cleanup, whitespace collapse) before
 * enforcing the final length limit in Unicode code points. This matches the sanitizer and
 * PostgreSQL VARCHAR(n) character limits, so NFC expansion cannot slip past validation and
 * combining/emoji text is not mis-counted by UTF-16 code units.
 */
function createAiProfileTextSchema(maxLength: number, message: string) {
  return z
    .string()
    .transform((value) => normalizeAiProfileText(value))
    .refine((value) => countUnicodeCodePoints(value) <= maxLength, { message })
    .nullable()
    .optional();
}

const BusinessCategorySchema = createAiProfileTextSchema(
  BusinessAiProfileLimits.CATEGORY,
  'Business category cannot exceed 80 characters'
);

const BusinessDescriptionSchema = createAiProfileTextSchema(
  BusinessAiProfileLimits.DESCRIPTION,
  'Business description cannot exceed 500 characters'
);

const CustomAiInstructionsSchema = createAiProfileTextSchema(
  BusinessAiProfileLimits.CUSTOM_INSTRUCTIONS,
  'Custom AI instructions cannot exceed 1000 characters'
);

const RestrictedClaimsSchema = createAiProfileTextSchema(
  BusinessAiProfileLimits.RESTRICTED_CLAIMS,
  'Restricted claims cannot exceed 1000 characters'
);

export const CreateTenantSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, { message: 'Business name must be at least 2 characters' })
      .max(150),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]+$/, {
        message: 'Slug must contain only lowercase alphanumeric characters and hyphens',
      })
      .min(2)
      .max(100)
      .optional(),
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, { message: 'Invalid hex color' })
      .optional(),
    ownerContactName: z.string().trim().min(2).max(100).optional().nullable(),
    ownerContactEmail: z.string().trim().email().max(255).optional().nullable(),
    ownerContactPhone: z.string().trim().max(30).optional().nullable(),
    operatorNotes: z.string().trim().max(2000).optional().nullable(),
    plan: TenantPlanEnum.optional(),
    aiMonthlyQuota: z.number().int().min(0).max(100_000).optional(),
    businessCategory: BusinessCategorySchema,
    businessDescription: BusinessDescriptionSchema,
    brandVoice: BrandVoiceEnum.optional(),
    preferredLanguage: PreferredLanguageSchema.optional(),
    customAiInstructions: CustomAiInstructionsSchema,
    restrictedClaims: RestrictedClaimsSchema,
  })
  .strict();

export const SwitchTenantSchema = z
  .object({
    tenantId: z.string().uuid({ message: 'Invalid tenant ID' }),
  })
  .strict();

export const UpdateTenantSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, { message: 'Business name must be at least 2 characters' })
      .max(150)
      .optional(),
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, { message: 'Invalid hex color' })
      .optional(),
    ownerContactName: z.string().trim().min(2).max(100).optional().nullable(),
    ownerContactEmail: z.string().trim().email().max(255).optional().nullable(),
    ownerContactPhone: z.string().trim().max(30).optional().nullable(),
    operatorNotes: z.string().trim().max(2000).optional().nullable(),
    businessCategory: BusinessCategorySchema,
    businessDescription: BusinessDescriptionSchema,
    brandVoice: BrandVoiceEnum.optional(),
    preferredLanguage: PreferredLanguageSchema.optional(),
    customAiInstructions: CustomAiInstructionsSchema,
    restrictedClaims: RestrictedClaimsSchema,
  })
  .strict()
  .refine(
    (data) =>
      data.displayName !== undefined ||
      data.brandColor !== undefined ||
      data.ownerContactName !== undefined ||
      data.ownerContactEmail !== undefined ||
      data.ownerContactPhone !== undefined ||
      data.operatorNotes !== undefined ||
      data.businessCategory !== undefined ||
      data.businessDescription !== undefined ||
      data.brandVoice !== undefined ||
      data.preferredLanguage !== undefined ||
      data.customAiInstructions !== undefined ||
      data.restrictedClaims !== undefined,
    { message: 'At least one field must be provided for tenant update' }
  );

export const OnboardTenantSchema = z
  .object({
    business: CreateTenantSchema,
    primaryLocation: CreateLocationSchema,
    services: z.array(CreateServiceSchema).max(50).optional().default([]),
    campaign: CreateCampaignSchema.optional(),
  })
  .strict();

export const TenantLifecycleActionSchema = z
  .object({
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict();

export const UpdateSubscriptionSchema = z
  .object({
    plan: TenantPlanEnum.optional(),
    status: SubscriptionStatusEnum.optional(),
    aiMonthlyQuota: z.number().int().min(0).max(100_000).optional(),
    amountInr: z.number().int().min(0).max(10_000_000).nullable().optional(),
    billingNotes: z.string().trim().max(2000).nullable().optional(),
    currentPeriodEnd: z.string().datetime().nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.plan !== undefined ||
      data.status !== undefined ||
      data.aiMonthlyQuota !== undefined ||
      data.amountInr !== undefined ||
      data.billingNotes !== undefined ||
      data.currentPeriodEnd !== undefined,
    { message: 'At least one subscription field must be provided' }
  );

export const AdminTenantListQuerySchema = z.object({
  search: z.string().trim().max(150).optional(),
  status: z.enum(['all', 'active', 'suspended', 'canceled']).optional().default('all'),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const AdminAuditLogQuerySchema = z.object({
  tenantId: z.string().uuid().optional(),
  action: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
});

export const AdminUsageQuerySchema = z.object({
  monthKey: z
    .string()
    .regex(/^\d{4}-\d{2}$/, { message: 'monthKey must match YYYY-MM format' })
    .optional(),
});

export type CreateTenantInput = z.infer<typeof CreateTenantSchema>;
export type SwitchTenantInput = z.infer<typeof SwitchTenantSchema>;
export type UpdateTenantInput = z.infer<typeof UpdateTenantSchema>;
export type OnboardTenantInput = z.infer<typeof OnboardTenantSchema>;
export type TenantLifecycleActionInput = z.infer<typeof TenantLifecycleActionSchema>;
export type UpdateSubscriptionInput = z.infer<typeof UpdateSubscriptionSchema>;
export type AdminTenantListQueryInput = z.infer<typeof AdminTenantListQuerySchema>;
export type AdminAuditLogQueryInput = z.infer<typeof AdminAuditLogQuerySchema>;
export type AdminUsageQueryInput = z.infer<typeof AdminUsageQuerySchema>;
