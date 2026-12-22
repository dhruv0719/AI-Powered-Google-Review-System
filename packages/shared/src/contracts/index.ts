import type {
  Role,
  TenantStatus,
  SubscriptionStatus,
  CampaignStatus,
  FeedbackStatus,
  BrandVoice,
} from '../constants/index.js';

export interface UserDTO {
  id: string;
  email: string;
  fullName: string;
  isPlatformAdmin: boolean;
  isActive?: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
}

export interface TenantDTO {
  id: string;
  slug: string;
  displayName: string;
  role: Role;
  status: TenantStatus;
  brandColor?: string | null;
  logoUrl?: string | null;
}

export interface AuthResponseDTO {
  user: UserDTO;
  activeTenant: TenantDTO | null;
  availableTenants: TenantDTO[];
}

export interface AdminAuditLogDTO {
  id: string;
  actorUserId: string | null;
  actorEmail: string;
  action: string;
  targetTenantId: string | null;
  targetEntityType: string | null;
  targetEntityId: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface TenantUsageSummaryDTO {
  tenantId: string;
  monthKey: string;
  draftsGenerated: number;
  insufficientContextCount: number;
  guardrailRejectedCount: number;
  quotaBlockedCount: number;
  sessionsCreated: number;
  aiMonthlyQuota: number;
  updatedAt: string;
}

export interface SubscriptionDTO {
  tenantId: string;
  plan: string;
  status: SubscriptionStatus;
  aiMonthlyQuota: number;
  billingNotes: string | null;
  amountInr: number | null;
  currentPeriodEnd: string | null;
  updatedAt: string;
}

export interface AdminTenantSummaryMetricsDTO {
  locationCount: number;
  activeLocationCount: number;
  activeCampaignCount: number;
  plan: string;
  subscriptionStatus: SubscriptionStatus;
  aiMonthlyQuota: number;
  currentMonthDraftsGenerated: number;
  currentMonthSessionsCreated: number;
}

export interface AdminTenantDTO {
  id: string;
  slug: string;
  displayName: string;
  status: TenantStatus;
  brandColor: string | null;
  businessCategory: string | null;
  businessDescription: string | null;
  brandVoice: BrandVoice;
  preferredLanguage: string;
  customAiInstructions: string | null;
  restrictedClaims: string | null;
  ownerContactName: string | null;
  ownerContactEmail: string | null;
  ownerContactPhone: string | null;
  operatorNotes: string | null;
  createdAt: string;
  updatedAt: string;
  summary?: AdminTenantSummaryMetricsDTO;
}

export interface AdminTenantDetailDTO {
  tenant: AdminTenantDTO;
  subscription: SubscriptionDTO;
  usage: TenantUsageSummaryDTO;
  stats: {
    locationCount: number;
    activeLocationCount: number;
    activeCampaignCount: number;
    historicalFeedbackCount: number;
  };
}

export interface AdminPlatformOverviewDTO {
  totalBusinesses: number;
  activeBusinesses: number;
  suspendedBusinesses: number;
  canceledBusinesses: number;
  totalLocations: number;
  activeCampaigns: number;
  currentMonthKey: string;
  currentMonthDraftsGenerated: number;
  currentMonthSessionsCreated: number;
  currentMonthQuotaBlockedCount: number;
  totalAuditEvents: number;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Array<{ field?: string; issue: string }>;
    requestId?: string;
    /** Safe positive retry delay in seconds for temporary availability failures. */
    retryAfterSeconds?: number;
  };
}

export interface LocationDTO {
  id: string;
  tenantId: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  phone: string | null;
  googleReviewUrl: string | null;
  isPrimary: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  activeServiceCount?: number;
}

export interface ServiceDTO {
  id: string;
  tenantId: string;
  locationId: string;
  name: string;
  description: string | null;
  displayOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignDTO {
  id: string;
  tenantId: string;
  locationId: string;
  name: string;
  code: string;
  publicUrl: string;
  status: CampaignStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PublicServiceItemDTO {
  id: string;
  name: string;
}

export interface PublicQRResolutionDTO {
  tenant: {
    displayName: string;
    brandColor: string;
  };
  location: {
    name: string;
    address: string | null;
    city: string | null;
    googleReviewUrl: string;
  };
  services: PublicServiceItemDTO[];
  features?: {
    aiAssistantEnabled: boolean;
  };
}

export interface PublicSessionResponseDTO {
  expiresAt: string;
}

export interface FeedbackServiceItemDTO {
  serviceId: string;
  name: string;
}

export interface PrivateFeedbackDTO {
  id: string;
  tenantId: string;
  locationId: string;
  campaignId: string;
  rating: number;
  feedbackText: string | null;
  customerContact: string | null;
  consentGiven: boolean;
  consentAt: string;
  consentVersion: string;
  status: FeedbackStatus;
  services: FeedbackServiceItemDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface FeedbackListResponseDTO {
  feedback: PrivateFeedbackDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
  };
}

export type {
  DraftGenerationRequestInput,
  DraftGenerationResponseDTO,
  DraftGenerationStatusType,
} from '../schemas/ai.schema.js';

