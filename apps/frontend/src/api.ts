import {
  LocationDTO,
  ServiceDTO,
  AdminTenantDTO,
  AdminTenantDetailDTO,
  AdminPlatformOverviewDTO,
  AdminAuditLogDTO,
  TenantUsageSummaryDTO,
  SubscriptionDTO,
  CampaignDTO,
  FeedbackListResponseDTO,
  CreatePrivateFeedbackInput,
  AuthResponseDTO,
  LoginInput,
  UpdateTenantInput,
  OnboardTenantInput,
  UpdateSubscriptionInput,
} from '@review-system/shared';
import { publicApi } from './services/publicApi.js';

const API_BASE = '/api/v1';

export interface PaginationInfo {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

function createAccessAuthError(status?: number): Error {
  const err = new Error(
    'Cloudflare Access verification expired or redirected. Refresh this page to complete Access verification, then sign in again.'
  );
  (err as any).code = 'CLOUDFLARE_ACCESS_EXPIRED';
  (err as any).isAccessAuthError = true;
  (err as any).status = status;
  return err;
}

export async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const hasBody = options.body !== undefined && options.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string>),
  };

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      credentials: 'include',
      headers,
    });
  } catch (networkErr: any) {
    // Browsers raise TypeError when a background fetch tries to follow a cross-origin redirect to Cloudflare Access
    const msg = String(networkErr?.message || '');
    if (msg.toLowerCase().includes('cloudflareaccess')) {
      throw createAccessAuthError(302);
    }
    throw networkErr;
  }

  if (
    res.type === 'opaqueredirect' ||
    (res.redirected && res.url && res.url.toLowerCase().includes('cloudflareaccess.com'))
  ) {
    throw createAccessAuthError(res.status || 302);
  }

  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
  const isJsonResponse = contentType.includes('application/json');

  if (!isJsonResponse && res.status !== 204) {
    // HTML / interstitial page or edge 401/403 without JSON API body indicates Cloudflare Access challenge/expiry
    if (
      contentType.includes('text/html') ||
      res.status === 401 ||
      res.status === 403 ||
      res.status === 302 ||
      res.redirected
    ) {
      throw createAccessAuthError(res.status);
    }
  }

  const data = await res.json().catch(() => null);

  if (!res.ok) {
    if (!data || typeof data !== 'object' || !data.error) {
      if (res.status === 401 || res.status === 403) {
        throw createAccessAuthError(res.status);
      }
      const err = new Error(`Request failed with status ${res.status}`);
      (err as any).status = res.status;
      throw err;
    }
    const errorMsg = data?.error?.message || `Request failed with status ${res.status}`;
    const err = new Error(errorMsg);
    (err as any).code = data?.error?.code;
    (err as any).details = data?.error?.details;
    (err as any).status = res.status;
    throw err;
  }

  return (data ?? {}) as T;
}

export const api = {
  // Auth Context
  getMe: () => request<AuthResponseDTO>('/auth/me'),
  login: (data: LoginInput) =>
    request<AuthResponseDTO>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  logout: () =>
    request<{ status: string }>('/auth/logout', {
      method: 'POST',
    }),

  // Operator Platform Overview, Usage & Audit Logs
  getOverview: () => request<AdminPlatformOverviewDTO>('/admin/overview'),
  getGlobalUsage: (monthKey?: string) => {
    const qs = monthKey ? `?monthKey=${encodeURIComponent(monthKey)}` : '';
    return request<{ monthKey: string; tenants: TenantUsageSummaryDTO[] }>(`/admin/usage${qs}`);
  },
  getAuditLogs: (params?: {
    tenantId?: string;
    action?: string;
    page?: number;
    limit?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.tenantId) q.set('tenantId', params.tenantId);
    if (params?.action) q.set('action', params.action);
    if (params?.page) q.set('page', String(params.page));
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request<{ logs: AdminAuditLogDTO[]; pagination: PaginationInfo }>(
      `/admin/audit-logs${qs}`
    );
  },

  // Business Directory, Onboarding & Management
  getTenants: (params?: {
    search?: string;
    status?: 'all' | 'active' | 'suspended';
    page?: number;
    limit?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.status) q.set('status', params.status);
    if (params?.page) q.set('page', String(params.page));
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request<{ tenants: AdminTenantDTO[]; pagination: PaginationInfo }>(
      `/admin/tenants${qs}`
    );
  },
  createTenant: (data: {
    displayName: string;
    slug?: string;
    brandColor?: string;
    ownerContactName?: string | null;
    ownerContactEmail?: string | null;
    ownerContactPhone?: string | null;
    operatorNotes?: string | null;
    businessCategory?: string | null;
    businessDescription?: string | null;
    brandVoice?: string;
    preferredLanguage?: string;
    customAiInstructions?: string | null;
    restrictedClaims?: string | null;
  }) =>
    request<AdminTenantDTO>('/admin/tenants', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  onboardTenant: (data: OnboardTenantInput) =>
    request<{
      tenant: AdminTenantDTO;
      subscription: SubscriptionDTO;
      primaryLocation: LocationDTO;
      services: ServiceDTO[];
      campaign: CampaignDTO | null;
    }>('/admin/tenants/onboard', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getTenantDetail: (tenantId: string) =>
    request<AdminTenantDetailDTO>(`/admin/tenants/${tenantId}`),
  updateTenant: (tenantId: string, data: UpdateTenantInput) =>
    request<AdminTenantDTO>(`/admin/tenants/${tenantId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  suspendTenant: (tenantId: string, reason?: string) =>
    request<AdminTenantDTO>(`/admin/tenants/${tenantId}/suspend`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  reactivateTenant: (tenantId: string, reason?: string) =>
    request<AdminTenantDTO>(`/admin/tenants/${tenantId}/reactivate`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  getSubscription: (tenantId: string) =>
    request<SubscriptionDTO>(`/admin/tenants/${tenantId}/subscription`),
  updateSubscription: (tenantId: string, data: UpdateSubscriptionInput) =>
    request<SubscriptionDTO>(`/admin/tenants/${tenantId}/subscription`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  getTenantUsage: (tenantId: string, monthKey?: string) => {
    const qs = monthKey ? `?monthKey=${encodeURIComponent(monthKey)}` : '';
    return request<TenantUsageSummaryDTO>(`/admin/tenants/${tenantId}/usage${qs}`);
  },

  // Locations
  getLocations: (tenantId: string, status: 'all' | 'active' | 'inactive' = 'all') =>
    request<{ locations: LocationDTO[] }>(`/admin/tenants/${tenantId}/locations?status=${status}`),
  createLocation: (
    tenantId: string,
    data: {
      name: string;
      address?: string | null;
      city?: string | null;
      state?: string | null;
      postalCode?: string | null;
      phone?: string | null;
      googleReviewUrl?: string | null;
      isPrimary?: boolean;
    }
  ) =>
    request<LocationDTO>(`/admin/tenants/${tenantId}/locations`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateLocation: (
    tenantId: string,
    locationId: string,
    data: {
      name?: string;
      address?: string | null;
      city?: string | null;
      state?: string | null;
      postalCode?: string | null;
      phone?: string | null;
      googleReviewUrl?: string | null;
      isPrimary?: boolean;
      isActive?: boolean;
      newPrimaryLocationId?: string;
    }
  ) =>
    request<LocationDTO>(`/admin/tenants/${tenantId}/locations/${locationId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  // Services
  getServices: (tenantId: string, locationId: string, status: 'all' | 'active' | 'inactive' = 'all') =>
    request<{ services: ServiceDTO[] }>(
      `/admin/tenants/${tenantId}/locations/${locationId}/services?status=${status}`
    ),
  createService: (
    tenantId: string,
    locationId: string,
    data: { name: string; description?: string | null; displayOrder?: number }
  ) =>
    request<ServiceDTO>(`/admin/tenants/${tenantId}/locations/${locationId}/services`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateService: (
    tenantId: string,
    locationId: string,
    serviceId: string,
    data: { name?: string; description?: string | null; displayOrder?: number; isActive?: boolean }
  ) =>
    request<ServiceDTO>(`/admin/tenants/${tenantId}/locations/${locationId}/services/${serviceId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  // QR Campaigns
  getCampaigns: (tenantId: string, locationId: string) =>
    request<{ campaigns: CampaignDTO[] }>(
      `/admin/tenants/${tenantId}/locations/${locationId}/campaigns`
    ),
  createCampaign: (tenantId: string, locationId: string, data: { name: string }) =>
    request<CampaignDTO>(`/admin/tenants/${tenantId}/locations/${locationId}/campaigns`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCampaign: (
    tenantId: string,
    locationId: string,
    campaignId: string,
    data: { name?: string; status?: 'active' | 'inactive' }
  ) =>
    request<CampaignDTO>(
      `/admin/tenants/${tenantId}/locations/${locationId}/campaigns/${campaignId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(data),
      }
    ),
  rotateCampaign: (tenantId: string, locationId: string, campaignId: string) =>
    request<CampaignDTO>(
      `/admin/tenants/${tenantId}/locations/${locationId}/campaigns/${campaignId}/rotate`,
      { method: 'POST' }
    ),
  revokeCampaign: (tenantId: string, locationId: string, campaignId: string) =>
    request<CampaignDTO>(
      `/admin/tenants/${tenantId}/locations/${locationId}/campaigns/${campaignId}/revoke`,
      { method: 'POST' }
    ),
  getCampaignQrSvgUrl: (tenantId: string, locationId: string, campaignId: string) =>
    `${API_BASE}/admin/tenants/${tenantId}/locations/${locationId}/campaigns/${campaignId}/qr.svg`,
  getCampaignQrPngUrl: (tenantId: string, locationId: string, campaignId: string, size = 512) =>
    `${API_BASE}/admin/tenants/${tenantId}/locations/${locationId}/campaigns/${campaignId}/qr.png?size=${size}`,

  // Historical Private Feedback (Strictly Read-Only in Operator Portal)
  getFeedback: (
    tenantId: string,
    params?: {
      locationId?: string;
      status?: 'new' | 'reviewed' | 'archived' | 'all';
      page?: number;
      limit?: number;
    }
  ) => {
    const q = new URLSearchParams();
    if (params?.locationId) q.set('locationId', params.locationId);
    if (params?.status) q.set('status', params.status);
    if (params?.page) q.set('page', String(params.page));
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request<FeedbackListResponseDTO>(`/admin/tenants/${tenantId}/feedback${qs}`);
  },

  // Public QR Journey (delegated to dedicated publicApi service)
  resolvePublicCampaign: (code: string) => publicApi.resolvePublicCampaign(code),
  createPublicSession: (code: string) => publicApi.createPublicSession(code),
  submitPublicFeedback: (code: string, data: CreatePrivateFeedbackInput) =>
    publicApi.submitPublicFeedback(code, data),
};
